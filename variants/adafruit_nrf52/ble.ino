/**
  This sketch compiles for the Adafruit nRF52 board family (Feather
  nRF52832/nRF52840, ItsyBitsy nRF52840, Circuit Playground Bluefruit,
  CLUE, Metro nRF52840, Nordic nRF52840/nRF52833 DK, Raytac nRF52840
  dongle, Particle Xenon) — Adafruit's own Adafruit_nRF52_Arduino core.

  See the tutorial at https://www.forward.com.au/pfod/pfodWeb/index.html

  Setup Notes:
  =============
  Install the latest pfodParser library from the Arduino library manager.
  Load this sketch.
  From the pfodParser library, in sub-directory pfodWeb, open pfodWeb.html in
  any web browser and select BLE connection, follow the pfodProxy
  instructions to start the pfodProxy, click Select BLE to choose this
  device and Connect via pfodProxy.

  For connecting via Android pfodApp, setup a connection in pfodApp. See
  https://www.forward.com.au/pfod/Android_pfodApp/pfodAppForAndroidGettingStarted.pdf

  Unlike ESP32's BLEDevice library, the nRF52's Bluefruit library's BLEUart
  class already implements the Stream interface (available/read/write/peek).
  It is only wrapped in the small pfodBLEUartStream class below so that a
  disconnect can feed the parser 0xFF}{!}, as variants/esp32/ble.ino does.
*/

#include <bluefruit.h>
#include <pfodBLEBufferedSerial.h>

// install pfodParser from the Arduino Library Manager
//    OR download the libraries from http://www.forward.com.au/pfod/pfodParserLibraries/index.html
// pfodParser.zip V5.1.14+ contains pfodParser, pfodSecurity, pfodDelay
#include <pfodParser.h>
#include <pfodDebugPtr.h>
#include "pfodMainMenu.h"

const char version[] = "V1";
const char* localName = "pfod_BLE";  // <<<<<<  change this string to customize the advertised name of your board

BLEUart bleuart;  // BLE UART service -- a Stream, wrapped by pfodBLEUartStream below to inject the disconnect close
BLEDis bledis;    // BLE device information service (optional, shown in scanners)

// =========== pfodBLEUartStream
// Thin Stream wrapper around BLEUart. BLEUart has no rx buffer we can add to, so on disconnect
// this wrapper feeds the parser 0xFF (pfodEOF, clears any partial msg) then "}{!}" (close connection),
// the same bytes variants/esp32/ble.ino adds to its rx buffer in onDisconnect().
// The leading '}' is deliberate: the parser treats the byte just before '{' as the message's
// dedup/seqNum char and drops a msg whose char equals the last accepted one. pfodEOF's init()
// does NOT clear a stale seqNum left by a partial (e.g. retried) msg cut off by the disconnect,
// so a plain "{!}" could be silently dropped as a duplicate. '}' is never a pfodWeb/pfodApp dedup
// char, so it overwrites any stale seqNum and the {!} is always accepted.
class pfodBLEUartStream : public Stream {
public:
  pfodBLEUartStream(BLEUart& _uart);
  void queueCloseConnection();
  int available();
  int read();
  int peek();
  size_t write(uint8_t b);
  size_t write(const uint8_t* bytes, size_t len);
  void flush();

private:
  BLEUart& uart;
  static const uint8_t closeBytes[5];
  volatile size_t closeIdx;  // next closeBytes[] byte to return, == sizeof(closeBytes) when none pending
};
const uint8_t pfodBLEUartStream::closeBytes[5] = { 0xFF, '}', '{', '!', '}' };

/**
 * Wrap a BLEUart.
 * @param _uart the BLEUart service the parser reads from / writes to
 */
pfodBLEUartStream::pfodBLEUartStream(BLEUart& _uart)
  : uart(_uart), closeIdx(sizeof(closeBytes)) {
}

/**
 * Called from disconnect_callback (Bluefruit task): arrange for the next reads to return
 * 0xFF}{!} ahead of any BLEUart data. A single aligned size_t write, so safe from the callback.
 */
void pfodBLEUartStream::queueCloseConnection() {
  closeIdx = 0;
}

/**
 * @return the number of pending close bytes if any are queued, else BLEUart's available()
 */
int pfodBLEUartStream::available() {
  size_t idx = closeIdx;
  if (idx < sizeof(closeBytes)) {
    return (int)(sizeof(closeBytes) - idx);
  }
  return uart.available();
}

/**
 * Return the next queued close byte, else the next BLEUart byte.
 * When the first close byte (0xFF) is returned, any bytes left in BLEUart from the dropped
 * connection are discarded first -- the 0xFF would discard a partial msg from them anyway and
 * there is no connection left to reply on.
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
 * Write one byte to BLEUart.
 * @return BLEUart's write() result
 */
size_t pfodBLEUartStream::write(uint8_t b) {
  return uart.write(b);
}

/**
 * Write a buffer to BLEUart.
 * @return BLEUart's write() result
 */
size_t pfodBLEUartStream::write(const uint8_t* bytes, size_t len) {
  return uart.write(bytes, len);
}

/**
 * Pass flush() through to BLEUart, unchanged from when BLEUart was connected directly.
 */
void pfodBLEUartStream::flush() {
  uart.flush();
}
// =========== end pfodBLEUartStream

pfodBLEUartStream bleStream(bleuart);  // parser reads/writes via this wrapper

pfodBLEBufferedSerial bleBufferedSerial;

pfodParser parser;                     // create a parser with menu version string to handle the pfod messages
handle_mainMenuFnPtr handle_mainMenu;  // pointer to fn the handles the main menu
static Print* debugPtr = NULL; // getDebugPtr() returns Print*

// Called by pfodMainMenu.cpp when it sees the {!} close-connection command.
// Bluefruit auto-restarts advertising on disconnect (see connect_callback /
// the restartOnDisconnect(true) call in startAdv() below), so there's
// nothing extra to do here.
void closeConnection(Stream* io) {
  (void)(io);
  // add any special code here to force connection to be dropped
}

void connect_callback(uint16_t conn_handle) {
  Serial.println("BLE Connected");
}

void disconnect_callback(uint16_t conn_handle, uint8_t reason) {
  (void)conn_handle;
  (void)reason;
  Serial.println("BLE Disconnected");
  bleStream.queueCloseConnection();  // parser sees 0xFF then }{!} -- clears any partial msg and closes the connection
}

void startAdv(void) {
  // Advertising packet
  Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
  Bluefruit.Advertising.addTxPower();
  Bluefruit.Advertising.addService(bleuart);

  // Secondary Scan Response packet (optional)
  Bluefruit.ScanResponse.addName();

  Bluefruit.Advertising.restartOnDisconnect(true);
  Bluefruit.Advertising.setInterval(32, 244);  // in units of 0.625 ms
  Bluefruit.Advertising.setFastTimeout(30);    // number of seconds in fast mode
  Bluefruit.Advertising.start(0);              // 0 = Don't stop advertising after n seconds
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

  Bluefruit.begin();
  Bluefruit.setTxPower(4);
  Bluefruit.setName(localName);
  Bluefruit.Periph.setConnectCallback(connect_callback);
  Bluefruit.Periph.setDisconnectCallback(disconnect_callback);

  bledis.setManufacturer("Adafruit Industries");
  bledis.begin();

  bleuart.begin();

  startAdv();
  Serial.println("BLE Advertising started");

  // connect parser
  parser.setVersion(version);
  parser.connect(bleBufferedSerial.connect(&bleStream));  // BLEUart via pfodBLEUartStream (injects close on disconnect)

  handle_mainMenu = init_pfodMainMenu(closeConnection, parser);  // intialize main menu (primed via the muted parser), returns pointer to mainMenu handler
  // <<<<<<<<< Your extra setup code goes here
}

// the loop routine runs over and over again forever:
void loop() {
  handle_mainMenu(parser);
  //  <<<<<<<<<<<  Your other loop() code goes here
}
