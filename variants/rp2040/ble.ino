/**
  This sketch compiles for the Raspberry Pi Pico W / Pico 2 W (and the other CYW43
  boards in the arduino-pico rp2040w bucket), using the arduino-pico core's own BLE
  library (BLE.h, BLEServiceUART -- the Nordic UART Service, as pfodWeb's BLE
  connection (via pfodProxy) and pfodApp expect).
  Tested compile with arduino-pico board support V6.1.1, not tested on hardware.

  See the tutorial at https://www.forward.com.au/pfod/pfodWeb/index.html

  Setup Notes:
  =============
  Install the latest pfodParser library from the Arduino library manager.
  In the Arduino IDE, select Tools > IP/Bluetooth Stack > "IPv4 + Bluetooth"
  (or any option with Bluetooth) -- BLE.h will not compile without it.
  Load this sketch.
  From the pfodParser library, in sub-directory pfodWeb, open pfodWeb.html in
  any web browser and select BLE connection, follow the pfodProxy
  instructions to start the pfodProxy, click Select BLE to choose this
  device and Connect via pfodProxy.

  For connecting via Android pfodApp, setup a connection in pfodApp. See
  https://www.forward.com.au/pfod/Android_pfodApp/pfodAppForAndroidGettingStarted.pdf

  BLEServiceUART already implements the Stream interface (available/read/write/peek).
  It is only wrapped in the small pfodBLEUartStream class below so that a
  disconnect can feed the parser 0xFF}{!}, as variants/esp32/ble.ino does.
  BTstack re-starts advertising itself after a disconnect.
*/

#include <BLE.h>
#include <pfodBLEBufferedSerial.h>

// install pfodParser from the Arduino Library Manager
//    OR download the libraries from http://www.forward.com.au/pfod/pfodParserLibraries/index.html
// pfodParser.zip V5.1.14+ contains pfodParser, pfodSecurity, pfodDelay
#include <pfodParser.h>
#include <pfodDebugPtr.h>
#include "pfodMainMenu.h"

const char version[] = "V1";
const char* localName = "pfod_BLE";  // <<<<<<  change this string to customize the advertised name of your board

// BLE UART service. rx queue 256 bytes (as variants/esp32/ble.ino BLE_RX_MAX_LENGTH, received bytes
// are dropped if it is full), tx queue 20 bytes = pfodBLEBufferedSerial's 20 byte send block, which
// it flush()es as one notification, and fits the minimum ATT MTU (23 - 3).
BLEServiceUART bleuart(256, 20);

// =========== pfodBLEUartStream
// Thin Stream wrapper around BLEServiceUART. Its rx queue is private, so on disconnect this
// wrapper feeds the parser 0xFF (pfodEOF, clears any partial msg) then "}{!}" (close connection),
// the same bytes variants/esp32/ble.ino adds to its rx buffer in onDisconnect().
// The leading '}' is deliberate: the parser treats the byte just before '{' as the message's
// dedup/seqNum char and drops a msg whose char equals the last accepted one. pfodEOF's init()
// does NOT clear a stale seqNum left by a partial (e.g. retried) msg cut off by the disconnect,
// so a plain "{!}" could be silently dropped as a duplicate. '}' is never a pfodWeb/pfodApp dedup
// char, so it overwrites any stale seqNum and the {!} is always accepted.
class pfodBLEUartStream : public Stream {
public:
  pfodBLEUartStream(BLEServiceUART& _uart);
  void queueCloseConnection();
  int available();
  int read();
  int peek();
  size_t write(uint8_t b);
  size_t write(const uint8_t* bytes, size_t len);
  void flush();

private:
  BLEServiceUART& uart;
  static const uint8_t closeBytes[5];
  volatile size_t closeIdx;  // next closeBytes[] byte to return, == sizeof(closeBytes) when none pending
};
const uint8_t pfodBLEUartStream::closeBytes[5] = { 0xFF, '}', '{', '!', '}' };

/**
 * Wrap a BLEServiceUART.
 * @param _uart the BLE UART service the parser reads from / writes to
 */
pfodBLEUartStream::pfodBLEUartStream(BLEServiceUART& _uart)
  : uart(_uart), closeIdx(sizeof(closeBytes)) {
}

/**
 * Called from onDisconnect (BTstack's async context, not loop()): arrange for the next reads
 * to return 0xFF}{!} ahead of any BLE UART data. A single aligned size_t write, so safe from there.
 */
void pfodBLEUartStream::queueCloseConnection() {
  closeIdx = 0;
}

/**
 * @return the number of pending close bytes if any are queued, else BLEServiceUART's available()
 */
int pfodBLEUartStream::available() {
  size_t idx = closeIdx;
  if (idx < sizeof(closeBytes)) {
    return (int)(sizeof(closeBytes) - idx);
  }
  return uart.available();
}

/**
 * Return the next queued close byte, else the next BLE UART byte.
 * When the first close byte (0xFF) is returned, any bytes left in the BLE UART rx queue from
 * the dropped connection are discarded first -- the 0xFF would discard a partial msg from them
 * anyway and there is no connection left to reply on.
 * @return next byte, or -1 if none
 */
int pfodBLEUartStream::read() {
  size_t idx = closeIdx;
  if (idx < sizeof(closeBytes)) {
    if (idx == 0) {
      while (uart.available()) {
        uart.read();  // discard stale bytes from the dropped connection
      }
    }
    closeIdx = idx + 1;
    return closeBytes[idx];
  }
  return uart.read();
}

/**
 * @return the next byte read() would return without consuming it, or -1 if none
 */
int pfodBLEUartStream::peek() {
  size_t idx = closeIdx;
  if (idx < sizeof(closeBytes)) {
    return closeBytes[idx];
  }
  return uart.peek();
}

/**
 * Queue one byte in the BLE UART tx queue (sent when full or on flush()).
 * @return BLEServiceUART's write() result
 */
size_t pfodBLEUartStream::write(uint8_t b) {
  return uart.write(b);
}

/**
 * Queue a buffer in the BLE UART tx queue.
 * @return BLEServiceUART's write() result
 */
size_t pfodBLEUartStream::write(const uint8_t* bytes, size_t len) {
  return uart.write(bytes, len);
}

/**
 * Send the queued tx bytes as one notification (pfodBLEBufferedSerial calls this after each block).
 */
void pfodBLEUartStream::flush() {
  uart.flush();
}
// =========== end pfodBLEUartStream

pfodBLEUartStream bleStream(bleuart);  // parser reads/writes via this wrapper

// BLE server connect / disconnect callbacks. These run in BTstack's async context, not loop(),
// so they only set state -- no Serial prints here.
class pfodBLEServerCallbacks : public BLEServerCallbacks {
public:
  /**
   * A central has connected. Nothing to do, the parser was reset by the 0xFF on the last disconnect.
   * @param p the server, unused
   */
  void onConnect(BLEServer* p) override {
    (void)p;
  }
  /**
   * The central has disconnected (or the link was lost): have the parser see 0xFF then }{!}
   * -- clears any partial msg and closes the connection.
   * @param p the server, unused
   */
  void onDisconnect(BLEServer* p) override {
    (void)p;
    bleStream.queueCloseConnection();
  }
};
pfodBLEServerCallbacks bleServerCallbacks;

pfodBLEBufferedSerial bleBufferedSerial;

pfodParser parser;                     // create a parser with menu version string to handle the pfod messages
handle_mainMenuFnPtr handle_mainMenu;  // pointer to fn the handles the main menu
static Print* debugPtr = NULL; // getDebugPtr() returns Print*

// Called by pfodMainMenu.cpp when it sees the {!} close-connection command.
// BTstack re-starts advertising after a disconnect, so there's nothing extra to do here.
void closeConnection(Stream* io) {
  (void)(io);
  // add any special code here to force connection to be dropped
}

// the setup routine runs once on reset:
void setup() {
  Serial.begin(115200);
  for (int i = 10; i > 0; i--) {
    Serial.print(i);
    Serial.print(' ');
    delay(500);
  }
  Serial.println();

  setDebugPtr(&Serial);      //set global debug
  debugPtr = getDebugPtr();  // enable extra debug here

  BLE.begin(localName);
  BLE.server()->setCallbacks(&bleServerCallbacks);
  BLE.server()->addService(&bleuart);  // the only service, so the NUS UUID is the one advertised
  BLE.startAdvertising();
  Serial.println("BLE Advertising started");

  // connect parser
  parser.setVersion(version);
  parser.connect(bleBufferedSerial.connect(&bleStream));  // BLEServiceUART via pfodBLEUartStream (injects close on disconnect)

  handle_mainMenu = init_pfodMainMenu(closeConnection, parser);  // intialize main menu (primed via the muted parser), returns pointer to mainMenu handler
  // <<<<<<<<< Your extra setup code goes here
}

// the loop routine runs over and over again forever:
void loop() {
  handle_mainMenu(parser);
  //  <<<<<<<<<<<  Your other loop() code goes here
}
