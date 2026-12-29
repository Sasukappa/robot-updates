#include "RobotUpdates.h"

#include <NetworkClient.h>
#include <NetworkUdp.h>
#include <Preferences.h>
#include <Update.h>
#include <cJSON.h>
#include <esp_mac.h>
#include <esp_netif.h>
#include <esp_ota_ops.h>
#include <sodium.h>

static const uint16_t APP_PORT = 4201; // also in src/boards.js
static const uint32_t LONGEST_CHECK = 10000; // milliseconds
static const uint32_t LONGEST_DOWNLOAD = 120000;
static const int LONGEST_RECEIPT = 4096;
static const int DIGEST_SIZE = crypto_hash_sha256_BYTES;
static const int MOST_STARTS = 3;
static const int BASE64URL = sodium_base64_VARIANT_URLSAFE_NO_PADDING;

// A new version has to prove itself. Until check() runs with a network, a
// restart brings back the old version.
extern "C" bool verifyRollbackLater() {
  return true;
}

static bool online() {
  esp_netif_t *network = esp_netif_get_default_netif();
  esp_netif_ip_info_t address;
  return network && esp_netif_get_ip_info(network, &address) == ESP_OK && address.ip.addr != 0;
}

static String boardId() {
  uint8_t mac[6] = {};
  esp_efuse_mac_get_default(mac);
  char id[13];
  snprintf(id, sizeof id, "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  return id;
}

static String encode(const uint8_t *digest) {
  char text[64];
  return sodium_bin2base64(text, sizeof text, digest, DIGEST_SIZE, BASE64URL);
}

// A compiled sketch ends with its own SHA-256. That is what a person approves.
static String runningFile() {
  uint8_t digest[DIGEST_SIZE];
  return esp_partition_get_sha256(esp_ota_get_running_partition(), digest) == ESP_OK ? encode(digest) : String();
}

// Remembers which file was installed last and how often, in case it never starts.
static int countStarts(const String &file) {
  Preferences memory;
  memory.begin("robot-updates");
  return memory.getString("file") == file ? memory.getInt("starts") : 0;
}

static void saveStarts(const String &file, int starts) {
  Preferences memory;
  memory.begin("robot-updates");
  memory.putString("file", file);
  memory.putInt("starts", starts);
}

// This version started and reached the network, so it can stay.
static void confirmVersion() {
  static bool confirmed = false;
  if (confirmed) return;
  confirmed = true;
  esp_ota_mark_app_valid_cancel_rollback();
  String file = runningFile();
  if (countStarts(file)) saveStarts(file, 0);
}

RobotUpdates::RobotUpdates(const char *robot, const char *approvalId, const char *app) : _app(app) {
  String label(robot);
  int at = label.lastIndexOf('@');
  _robot = label.substring(label.indexOf(':') + 1, at);
  _version = label.substring(at + 1).toInt();

  String id(approvalId);
  _account = id.substring(0, id.indexOf('.'));
  _keys = id.substring(id.indexOf('.') + 1);

  _fixedApp = _app.length() > 0;
  if (_fixedApp && _app.indexOf(':') < 0) _app += ":" + String(APP_PORT);
}

void RobotUpdates::check(uint32_t secondsToWait) {
  for (uint32_t start = millis(); !online() && millis() - start < secondsToWait * 1000;) delay(100);
  lookForUpdate();
}

void RobotUpdates::checkEvery(uint32_t seconds) {
  if (millis() - _checkedAt >= seconds * 1000) lookForUpdate();
}

void RobotUpdates::lookForUpdate() {
  if (online()) {
    confirmVersion();
    String receipt = checkIn();
    _note = receipt.length() ? install(receipt) : String();
    if (_note.length()) {
      log_w("%s", _note.c_str());
      checkIn(); // so the app shows what went wrong
    }
  }
  _checkedAt = millis();
}

// Asks the whole network, because a laptop's address often changes.
static String findApp() {
  NetworkUDP radio;
  String found;
  radio.begin(APP_PORT);
  for (int i = 0; i < 60 && !found.length(); i++) {
    if (i % 20 == 0) {
      radio.beginPacket(IPAddress(255, 255, 255, 255), APP_PORT);
      radio.print("robot-updates?");
      radio.endPacket();
    }
    delay(25);
    char reply[16] = "";
    if (radio.parsePacket() > 0 && radio.read(reply, sizeof reply - 1) > 0 && !strcmp(reply, "robot-updates!")) {
      found = radio.remoteIP().toString() + ":" + APP_PORT;
      log_i("Found the app at %s", found.c_str());
    }
  }
  radio.stop();
  return found;
}

// Reads what has arrived. Waits up to 5 seconds for it, but never past `end`:
// a device that sends one byte at a time must not stop a robot for hours.
static int readSome(NetworkClient &app, uint8_t *buffer, int size, uint32_t end) {
  for (uint32_t start = millis(); millis() - start < 5000 && (int32_t)(end - millis()) > 0; delay(2)) {
    int count = app.read(buffer, size);
    if (count) return count; // negative if the connection broke
  }
  return 0;
}

// Sends a request and returns the size of the answer, or -1 if there is none.
// HTTPClient would do the same, but adds 120 KB to every sketch.
static int ask(NetworkClient &app, const String &address, uint32_t end, const String &request, const String &body = "") {
  int colon = address.indexOf(':');
  if (!app.connect(address.substring(0, colon).c_str(), address.substring(colon + 1).toInt(), 3000)) return -1;
  app.print(request + " HTTP/1.0\r\nContent-Length: " + body.length() + "\r\n\r\n" + body);

  String head;
  while (!head.endsWith("\r\n\r\n")) {
    uint8_t next;
    if (head.length() > 1000 || readSome(app, &next, 1, end) != 1) return -1;
    head += (char)next;
  }
  head.toLowerCase();
  int size = head.indexOf("\r\ncontent-length:");
  bool found = head.substring(9, 12) == "200" && size > 0;
  return found ? head.substring(size + 17).toInt() : 0;
}

// Tells the app what this board runs. The answer is a 1claw receipt if there is
// something newer.
String RobotUpdates::checkIn() {
  if (!_app.length()) _app = findApp();
  if (!_app.length()) return "";

  NetworkClient app;
  uint32_t end = millis() + LONGEST_CHECK;
  int size = ask(
    app, _app, end, "POST /check",
    "board=" + boardId() + "\nrobot=" + _robot + "\nversion=" + _version + "\nchip=" + CONFIG_IDF_FIRMWARE_CHIP_ID
      + "\nfile=" + runningFile() + "\nnote=" + _note
  );
  if (size < 0 && !_fixedApp) _app = ""; // look for it again next time
  if (size <= 0 || size > LONGEST_RECEIPT) return "";

  std::unique_ptr<char[]> receipt(new char[size + 1]());
  for (int done = 0; done < size;) {
    int count = readSome(app, (uint8_t *)receipt.get() + done, size - done, end);
    if (count <= 0) return "";
    done += count;
  }
  return receipt.get();
}

static bool signedBy(const String &key, const String &receipt) {
  uint8_t publicKey[crypto_sign_PUBLICKEYBYTES], signature[crypto_sign_BYTES];
  size_t keySize = 0, signatureSize = 0;
  int dot = receipt.lastIndexOf('.');
  const char *end = receipt.c_str() + dot + 1;
  return dot > 0
    && sodium_base642bin(publicKey, sizeof publicKey, key.c_str(), key.length(), nullptr, &keySize, nullptr, BASE64URL) == 0
    && sodium_base642bin(signature, sizeof signature, end, strlen(end), nullptr, &signatureSize, nullptr, BASE64URL) == 0
    && keySize == sizeof publicKey && signatureSize == sizeof signature
    && crypto_sign_verify_detached(signature, (const uint8_t *)receipt.c_str(), dot, publicKey) == 0;
}

bool RobotUpdates::signedBy1claw(const String &receipt) {
  for (int start = 0; start < (int)_keys.length();) {
    int end = _keys.indexOf('.', start);
    if (end < 0) end = _keys.length();
    if (signedBy(_keys.substring(start, end), receipt)) return true;
    start = end + 1;
  }
  return false;
}

static String field(const cJSON *object, const char *name) {
  const char *text = cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(object, name));
  return text ? text : "";
}

// Reads what was approved. Returns the reason if this board shouldn't install it.
String RobotUpdates::readApproval(const String &receipt, int &version, String &file) {
  if (!signedBy1claw(receipt)) return "1claw didn't sign the approval this board was offered.";

  String part = receipt.substring(receipt.indexOf('.') + 1, receipt.lastIndexOf('.'));
  std::unique_ptr<uint8_t[]> text(new uint8_t[part.length()]);
  size_t size = 0;
  sodium_base642bin(text.get(), part.length(), part.c_str(), part.length(), nullptr, &size, nullptr, BASE64URL);
  cJSON *approval = cJSON_ParseWithLength((const char *)text.get(), size);
  bool approved = cJSON_GetNumberValue(cJSON_GetObjectItemCaseSensitive(approval, "v")) == 1
    && field(approval, "action") == "firmware.release" && field(approval, "decision") == "approved";
  String account = field(approval, "org_id");
  String target = field(approval, "target_id");
  file = field(approval, "challenge");
  cJSON_Delete(approval);

  int at = target.lastIndexOf('@');
  version = target.substring(at + 1).toInt();
  if (!approved) return "Refused " + target + ", because it wasn't approved.";
  if (account != _account) return "Refused version " + String(version) + ", because it was approved from another 1claw account.";
  if (target.substring(0, at) != _robot) return "Refused " + target + ", because it is for another robot.";

  String running = runningFile();
  bool replaces = version == _version && running.length() && running != file;
  if (version <= _version && !replaces) return "Refused version " + String(version) + ", because it isn't newer.";
  return "";
}

// Installs what the receipt is for and restarts. Returns the reason if it can't.
String RobotUpdates::install(const String &receipt) {
  int version;
  String file;
  String reason = readApproval(receipt, version, file);
  if (reason.length()) return reason;

  String name = "Version " + String(version);
  int starts = countStarts(file);
  if (starts >= MOST_STARTS) {
    return name + " failed to start " + starts + " times, so this board stays on version " + _version + " until there is a newer one.";
  }
  if (starts) {
    _note = name + " failed to start. Trying again.";
    checkIn();
  }

  log_i("Installing version %d", version);
  NetworkClient app;
  uint32_t end = millis() + LONGEST_DOWNLOAD;
  int size = ask(app, _app, end, "GET /files/" + file + "?board=" + boardId());
  if (size <= DIGEST_SIZE) return name + " couldn't be downloaded.";
  if (!Update.begin(size)) return name + " doesn't fit. Choose a partition scheme with OTA in the Arduino IDE and flash this board over USB.";

  // Nothing here makes the board use the new file yet. Update.end() does.
  crypto_hash_sha256_state hash;
  crypto_hash_sha256_init(&hash);
  uint8_t buffer[1024];
  for (int done = 0; done < size;) {
    int count = readSome(app, buffer, min(size - done, (int)sizeof buffer), end);
    if (count <= 0 || (int)Update.write(buffer, count) != count) {
      Update.abort();
      return "The download of version " + String(version) + " stopped halfway.";
    }
    // The last 32 bytes are the digest of everything before them.
    int content = min(count, size - DIGEST_SIZE - done);
    if (content > 0) crypto_hash_sha256_update(&hash, buffer, content);
    done += count;
  }

  uint8_t digest[DIGEST_SIZE];
  crypto_hash_sha256_final(&hash, digest);
  if (encode(digest) != file) {
    Update.abort();
    return "Refused version " + String(version) + ", because the file isn't the one that was approved.";
  }
  if (!Update.end()) return name + " couldn't be installed: " + Update.errorString() + ".";

  saveStarts(file, starts + 1);
  ESP.restart();
  return "";
}
