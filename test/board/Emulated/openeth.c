// The driver for the emulator's network card comes with ESP-IDF, but the
// Arduino boards package leaves it out.
#define CONFIG_ETH_USE_OPENETH 1
#define CONFIG_ETH_OPENETH_DMA_RX_BUFFER_NUM 4
#define CONFIG_ETH_OPENETH_DMA_TX_BUFFER_NUM 1
#include "esp-idf/esp_eth_mac_openeth.c"
