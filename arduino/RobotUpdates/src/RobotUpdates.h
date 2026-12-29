// Wi-Fi updates for ESP32 robots. Only installs what a person approved in 1claw.
// https://github.com/Sasukappa/robot-updates
#pragma once

#include <Arduino.h>

// The robot's name and the version of this sketch, like ROBOT("line-robot", 14).
// Raise the number for every version you release.
#define ROBOT(name, version) "robot-updates:" name "@" ROBOT_NUMBER(version) ";"
#define ROBOT_NUMBER(version) ROBOT_TEXT(version)
#define ROBOT_TEXT(version) #version

class RobotUpdates {
public:
  // The approval ID is on the app's Set up page. Boards find the app by
  // themselves. If your network doesn't allow that, add the laptop's address
  // as the third value, like "192.168.1.20".
  RobotUpdates(const char *robot, const char *approvalId, const char *app = "");

  // Installs a newer approved version, if there is one, and restarts the board.
  // That can take a minute, so only call it while the robot stands still.
  // Waits for the network first, because Wi-Fi needs a moment to connect.
  void check(uint32_t secondsToWait = 10);

  // The same for loop(), at most once every `seconds` and without waiting.
  void checkEvery(uint32_t seconds);

private:
  void lookForUpdate();
  String checkIn();
  String install(const String &receipt);
  String readApproval(const String &receipt, int &version, String &file);
  bool signedBy1claw(const String &receipt);

  String _robot;
  int _version;
  String _account;
  String _keys;
  String _app;
  bool _fixedApp;
  String _note;
  uint32_t _checkedAt = 0;
};
