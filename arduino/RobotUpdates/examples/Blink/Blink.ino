// Blinks an LED and updates itself over Wi-Fi.
// 1. Fill in the network and the approval ID from the app's Set up page.
// 2. Flash this once over USB.
// 3. Change something, raise the version, choose Sketch > Export Compiled Binary
//    and release the .ino.bin file in the app.
#include <WiFi.h>
#include <RobotUpdates.h>

RobotUpdates updates(ROBOT("blink", 1), "paste your approval ID here");

const int LED = 2;

void setup() {
  pinMode(LED, OUTPUT);
  WiFi.begin("your network", "its password");
  updates.check();
}

void loop() {
  digitalWrite(LED, !digitalRead(LED));
  delay(500);

  // A real robot should only do this while it stands still.
  updates.checkEvery(60);
}
