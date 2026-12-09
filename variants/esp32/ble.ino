/**
  This sketch compiles for ESP32, ESP32C3.  Should also work for other ESP32 variants but has not been tested on all of them
  The project has been tested using Arduino IDE V2.3.6, ESP32 board support V3.3.2
  NOTE: Choose memory setting with at least 2M APP  E.g NO OTA (2M APP/2M SPIFFS)
  
  See the tutorial at https://www.forward.com.au/pfod/pfodWeb/index.html

  Setup Notes:
  =============
  Install the latest pfodParser librarie from the library manager
  Load this sketch
  NOTE: Choose memory setting with at least 2M APP  E.g NO OTA (2M APP/2M SPIFFS)
  From the pfodParse library, in sub-directory pfodWeb, open pfodWeb.html in any web browser
  and select BLE connection,  follow the pfodProxy instructions to start the pfodProxy
  click Select BLE to choose this device and Connect via pfodProxy

  For connecting via Android pfodApp, setup a connection in pfodApp. See https://www.forward.com.au/pfod/Android_pfodApp/pfodAppForAndroidGettingStarted.pdf

*/

#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLEServer.h>
#include <BLE2902.h>

// ble receive/read
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include "freertos/semphr.h"

SemaphoreHandle_t receive_read_lock = NULL;

// install pfodParser from the Arduino Library Manager
//    OR download the libraries from http://www.forward.com.au/pfod/pfodParserLibraries/index.html
// pfodParser.zip V5.1.14+ contains pfodParser, pfodSecurity, pfodDelay, pfodBLEBufferedSerial
#include <pfodParser.h>

#include <pfodBLEBufferedSerial.h>  // used to prevent flooding bluetooth sends
#include <pfodDebugPtr.h>
#include "pfodMainMenu.h"

const char version[] = "V1";
// =========== pfodBLESerial definitions
const char* localName = "pfod_BLE";  // <<<<<<  change this string to customize the adverised name of your board
class pfodBLESerial : public Stream, public BLEServerCallbacks, public BLECharacteristicCallbacks {
public:
  pfodBLESerial();
  void begin();
  void poll();
  size_t write(uint8_t);
  size_t write(const uint8_t*, size_t);
  int read();
  int available();
  void flush();
  int peek();
  void close();
  bool isConnected();
  static void addReceiveBytes(const uint8_t* bytes, size_t len);
  const static uint8_t pfodEOF[1];
  const static char* pfodCloseConnection;
  volatile static bool connected;
  void onConnect(BLEServer* serverPtr);
  void onDisconnect(BLEServer* serverPtr);
  void onWrite(BLECharacteristic* pCharacteristic);

private:
  static const int BLE_MAX_LENGTH = 20;
  static const int BLE_RX_MAX_LENGTH = 256;
  static volatile size_t rxHead;
  static volatile size_t rxTail;
  volatile static uint8_t rxBuffer[BLE_RX_MAX_LENGTH];
  size_t txIdx;
  volatile uint8_t txBuffer[BLE_MAX_LENGTH];
};
volatile size_t pfodBLESerial::rxHead = 0;
volatile size_t pfodBLESerial::rxTail = 0;
volatile uint8_t pfodBLESerial::rxBuffer[BLE_RX_MAX_LENGTH];
const uint8_t pfodBLESerial::pfodEOF[1] = { (uint8_t)-1 };
// Injected into the rx buffer on disconnect (after pfodEOF) so the parser closes the connection.
// The leading '}' is deliberate: the parser treats the byte just before '{' as the message's
// dedup/seqNum char and drops a msg whose char equals the last accepted one. pfodEOF's init()
// does NOT clear a stale seqNum left by a partial (e.g. retried) msg cut off by the disconnect,
// so a plain "{!}" could be silently dropped as a duplicate. '}' is never a pfodWeb/pfodApp dedup
// char, so it overwrites any stale seqNum and the {!} is always accepted.
const char* pfodBLESerial::pfodCloseConnection = "}{!}";
volatile bool pfodBLESerial::connected = false;

#define SERVICE_UUID "6E400001-B5A3-F393-E0A9-E50E24DCCA9E"  // UART service UUID
#define CHARACTERISTIC_UUID_RX "6E400002-B5A3-F393-E0A9-E50E24DCCA9E"
#define CHARACTERISTIC_UUID_TX "6E400003-B5A3-F393-E0A9-E50E24DCCA9E"
// NOTE: the reverse characteristics do no work
BLEServer* serverPtr = NULL;
BLECharacteristic* characteristicTXPtr;
// =========== end pfodBLESerial definitions

pfodParser parser;                  // create a parser with menu version string to handle the pfod messages
pfodBLESerial bleSerial;                  // create a BLE serial connection
pfodBLEBufferedSerial bleBufferedSerial;  // create a BLE serial connection

handle_mainMenuFnPtr handle_mainMenu; // pointer to fn the handles the main menu
static Print* debugPtr = NULL; // getDebugPtr() returns Print*

// Called by pfodMainMenu.cpp when it sees the {!} close-connection command.
// BLE already re-advertises on disconnect (see onDisconnect below), so
// there's nothing extra to do here .
void closeConnection(Stream *io) {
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

  // Create the BLE Device
  BLEDevice::init(localName);
  // Create the BLE Server
  serverPtr = BLEDevice::createServer();
  serverPtr->setCallbacks(&bleSerial);
  // Create the BLE Service
  BLEService* servicePtr = serverPtr->createService(SERVICE_UUID);
  // Create a BLE Characteristic
  characteristicTXPtr = servicePtr->createCharacteristic(CHARACTERISTIC_UUID_TX, BLECharacteristic::PROPERTY_NOTIFY);
  characteristicTXPtr->addDescriptor(new BLE2902());
  BLECharacteristic* characteristicRXPtr = servicePtr->createCharacteristic(CHARACTERISTIC_UUID_RX, BLECharacteristic::PROPERTY_WRITE);
  characteristicRXPtr->setCallbacks(&bleSerial);

  serverPtr->getAdvertising()->addServiceUUID(BLEUUID(SERVICE_UUID));
  // Start the service
  servicePtr->start();
  // Start advertising
  serverPtr->getAdvertising()->start();
  Serial.println("BLE Server and Advertising started");

  bleSerial.begin();
  // connect parser
  parser.setVersion(version);
  parser.connect(bleBufferedSerial.connect(&bleSerial));  // connect the parser to the i/o stream via buffer

  handle_mainMenu = init_pfodMainMenu(closeConnection, parser); // intialize main menu (primed via the muted parser), returns pointer to mainMenu handler
  // <<<<<<<<< Your extra setup code goes here
}


// the loop routine runs over and over again forever:
void loop() {
  handle_mainMenu(parser);
  //  <<<<<<<<<<<  Your other loop() code goes here
}


// ========== pfodBLESerial methods
pfodBLESerial::pfodBLESerial() {}

bool pfodBLESerial::isConnected() {
  return (connected);
}
void pfodBLESerial::begin() {
  receive_read_lock = xSemaphoreCreateRecursiveMutex();
  if (!receive_read_lock) {
    while (1) {
      Serial.println("Failed to create receive_read_lock");
      delay(3000);
    }
  }
}

void pfodBLESerial::close() {}

void pfodBLESerial::poll() {}

size_t pfodBLESerial::write(const uint8_t* bytes, size_t len) {
  for (size_t i = 0; i < len; i++) {
    write(bytes[i]);
  }
  return len;  // just assume it is all written
}

size_t pfodBLESerial::write(uint8_t b) {
  if (!isConnected()) {
    return 1;
  }
  txBuffer[txIdx++] = b;
  if ((txIdx == sizeof(txBuffer)) || (b == ((uint8_t)'\n')) || (b == ((uint8_t)'}'))) {
    flush();  // send this buffer if full or end of msg or rawdata newline
  }
  return 1;
}

int pfodBLESerial::read() {
  uint8_t b = 0;
  if (xSemaphoreTakeRecursive(receive_read_lock, portMAX_DELAY)) {
    if (rxTail == rxHead) {
      return -1;
    }
    // note increment rxHead befor writing
    // so need to increment rxTail befor reading
    rxTail = (rxTail + 1) % sizeof(rxBuffer);
    b = rxBuffer[rxTail];
    xSemaphoreGiveRecursive(receive_read_lock);
  }
  return b;
}

// called as part of parser.parse() so will poll() each loop()
int pfodBLESerial::available() {
  int rtn = 0;
  flush();  // send any pending data now. This happens at the top of each loop()
  if (xSemaphoreTakeRecursive(receive_read_lock, portMAX_DELAY)) {
    rtn = ((rxHead + sizeof(rxBuffer)) - rxTail) % sizeof(rxBuffer);
    xSemaphoreGiveRecursive(receive_read_lock);
  }
  return rtn;
}

void pfodBLESerial::flush() {
  if (txIdx == 0) {
    return;
  }
  characteristicTXPtr->setValue((uint8_t*)txBuffer, txIdx);
  txIdx = 0;
  characteristicTXPtr->notify();
}

int pfodBLESerial::peek() {
  uint8_t byte = 0;
  if (xSemaphoreTakeRecursive(receive_read_lock, portMAX_DELAY)) {
    if (rxTail == rxHead) {
      return -1;
    }
    size_t nextIdx = (rxTail + 1) % sizeof(rxBuffer);
    byte = rxBuffer[nextIdx];
    xSemaphoreGiveRecursive(receive_read_lock);
  }
  return byte;
}

void pfodBLESerial::addReceiveBytes(const uint8_t* bytes, size_t len) {
  // note increment rxHead befor writing
  // so need to increment rxTail befor reading
  if (xSemaphoreTakeRecursive(receive_read_lock, portMAX_DELAY)) {
    for (size_t i = 0; i < len; i++) {
      rxHead = (rxHead + 1) % sizeof(rxBuffer);
      rxBuffer[rxHead] = bytes[i];
    }
    xSemaphoreGiveRecursive(receive_read_lock);
  }
}

//=========== ESP32 BLE callback methods
void pfodBLESerial::onConnect(BLEServer* serverPtr) {
  Serial.println("Connect");
  // clear parser with -1 in case partial message left, should not be one
  addReceiveBytes(bleSerial.pfodEOF, sizeof(pfodEOF));
  connected = true;
}

void pfodBLESerial::onDisconnect(BLEServer* serverPtr) {
  Serial.println("Disconnect");
  // clear parser with -1 and insert }{!} incase connection just lost (see pfodCloseConnection for why the leading })
  addReceiveBytes(bleSerial.pfodEOF, sizeof(pfodEOF));
  // strlen, not sizeof: pfodCloseConnection is a const char* so sizeof gives the pointer size
  addReceiveBytes((const uint8_t*)pfodCloseConnection, strlen(pfodCloseConnection));
  serverPtr->getAdvertising()->start();
  connected = false;
  Serial.println("Start Advert");
}

void pfodBLESerial::onWrite(BLECharacteristic* pCharacteristic) {
  uint8_t* data = (uint8_t*)pCharacteristic->getData();
  size_t len = pCharacteristic->getLength();
  addReceiveBytes((const uint8_t*)data, len);
}
//======================= end pfodBLESerial methods


