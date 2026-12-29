// The library on an emulated ESP32, which has a network cable instead of Wi-Fi.
#include <RobotUpdates.h>
#include "cable.h"
#include "config.h" // written by board.test.js

RobotUpdates updates(ROBOT("test-robot", VERSION), APPROVAL_ID, SERVER);

void setup() {
  Serial.begin(115200);
  Serial.printf("%s! Version %d starts\n", GREETING, VERSION);
  if (CRASHES) abort();
  connectCable();
  updates.check();
}

void loop() {
  updates.checkEvery(0);
  Serial.printf("Version %d keeps running, %lu bytes free\n", VERSION, (unsigned long)ESP.getFreeHeap());
  delay(200);
}
