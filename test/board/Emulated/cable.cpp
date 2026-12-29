// Connects the emulator's network card. Real boards use WiFi.begin() instead.
#include "cable.h"

#include <Network.h>
#include <esp_eth.h>
#include <esp_netif.h>

extern "C" esp_eth_mac_t *esp_eth_mac_new_openeth(const eth_mac_config_t *config);

static volatile bool connected = false;

static void gotAddress(void *, esp_event_base_t, int32_t, void *) {
  connected = true;
}

void connectCable() {
  Network.begin();
  esp_netif_config_t netifConfig = ESP_NETIF_DEFAULT_ETH();
  esp_netif_t *netif = esp_netif_new(&netifConfig);

  eth_mac_config_t macConfig = ETH_MAC_DEFAULT_CONFIG();
  eth_phy_config_t phyConfig = ETH_PHY_DEFAULT_CONFIG();
  phyConfig.autonego_timeout_ms = 100;
  phyConfig.reset_gpio_num = -1;
  esp_eth_config_t config = ETH_DEFAULT_CONFIG(esp_eth_mac_new_openeth(&macConfig), esp_eth_phy_new_dp83848(&phyConfig));

  esp_eth_handle_t card = nullptr;
  uint8_t address[] = {0x02, 0, 0, 0, 0, 1};
  ESP_ERROR_CHECK(esp_eth_driver_install(&config, &card));
  ESP_ERROR_CHECK(esp_eth_ioctl(card, ETH_CMD_S_MAC_ADDR, address));
  ESP_ERROR_CHECK(esp_netif_attach(netif, esp_eth_new_netif_glue(card)));
  ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_ETH_GOT_IP, gotAddress, nullptr));
  ESP_ERROR_CHECK(esp_eth_start(card));
  while (!connected) delay(50);
}
