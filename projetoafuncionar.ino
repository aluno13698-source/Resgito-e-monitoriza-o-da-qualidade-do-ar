#include <SPI.h>
#include <WiFiNINA.h>
#include <DHT.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1351.h>

// Credenciais e servidor
const char* ssid     = "Domi";
const char* password = "pelomenosnao";
const char* servidor = "resgito-e-monitoriza-o-da-qualidade-do-ar.onrender.com";

// Configuração do Display OLED (128x128 RGB SPI)
#define SCREEN_WIDTH  128
#define SCREEN_HEIGHT 128

#define CS_PIN   10
#define DC_PIN   9
#define MOSI_PIN 11
#define SCLK_PIN 13
#define RST_PIN  8

// Pinos do LED e do Buzzer
#define LED_R      5
#define LED_G      6
#define BUZZER_PIN 3

// Cores RGB565 para o Display
#define BLACK   0x0000
#define WHITE   0xFFFF
#define RED     0xF800
#define GREEN   0x07E0
#define BLUE    0x001F
#define YELLOW  0xFFE0
#define CYAN    0x07FF
#define ORANGE  0xFD20

// Pinos explícitos originais para o display OLED funcionar no Uno WiFi Rev2
Adafruit_SSD1351 tft = Adafruit_SSD1351(SCREEN_WIDTH, SCREEN_HEIGHT, CS_PIN, DC_PIN, MOSI_PIN, SCLK_PIN, RST_PIN);

// Configuração do DHT22
#define DHTPIN 4
#define DHTTYPE DHT22
DHT dht(DHTPIN, DHTTYPE);

// Sensores Analógicos
#define MQ2PIN A0
#define LDRPIN A1
#define MQ4PIN A2

unsigned long ultimoEnvio = 0;
const unsigned long intervaloEnvio = 5000;

// Cores do OLED sincronizadas com o server.js:
// corFundo, corTexto, corTemp, corHum, corGas, corLuz, corAlerta
uint16_t corFundo  = BLACK;
uint16_t corTexto  = WHITE;
uint16_t corTemp   = CYAN;
uint16_t corHum    = 0x34DF;
uint16_t corGas    = ORANGE;
uint16_t corLuz    = YELLOW;
uint16_t corAlerta = RED;

bool alertaAtivo   = false;
bool servidorOk    = false;
bool buzzerAtivo   = true;
int  musicaAlerta  = 1;

WiFiSSLClient client;

// Converte hex RGB888 (ex: "FF0000") enviado pelo server.js para RGB565 do OLED
uint16_t hexParaRGB565(String hex) {
  hex.trim();
  if (hex.startsWith("#")) hex.remove(0, 1);
  if (hex.length() != 6) return WHITE;
  long rgb = strtol(hex.c_str(), NULL, 16);
  uint8_t r = (rgb >> 16) & 0xFF;
  uint8_t g = (rgb >> 8) & 0xFF;
  uint8_t b = rgb & 0xFF;
  return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3);
}

void lerCoresServidor(String v) {
  // Ordem do server.js: corFundo,corTexto,corTemp,corHum,corGas,corLuz,corAlerta
  int idx = 0;
  int ini = 0;
  while (idx < 7) {
    int fim = v.indexOf(',', ini);
    if (fim < 0) fim = v.length();
    if (fim <= ini) break;
    String c = v.substring(ini, fim);
    uint16_t cor565 = hexParaRGB565(c);
    if (idx == 0) corFundo  = cor565;
    if (idx == 1) corTexto  = cor565;
    if (idx == 2) corTemp   = cor565;
    if (idx == 3) corHum    = cor565;
    if (idx == 4) corGas    = cor565;
    if (idx == 5) corLuz    = cor565;
    if (idx == 6) corAlerta = cor565;
    ini = fim + 1;
    idx++;
  }
}

void lerBuzzerServidor(String v) {
  // Formato do server.js: "ON:1" ou "OFF:0"
  v.trim();
  v.toUpperCase();
  buzzerAtivo = v.startsWith("ON");
  int doisPontos = v.indexOf(':');
  if (doisPontos >= 0) {
    musicaAlerta = v.substring(doisPontos + 1).toInt();
  }
}

void ligarWiFi() {
  digitalWrite(LED_R, HIGH);
  digitalWrite(LED_G, LOW);
  noTone(BUZZER_PIN);

  while (WiFi.status() != WL_CONNECTED) {
    Serial.print("[WIFI] A ligar a ");
    Serial.println(ssid);
    WiFi.begin(ssid, password);
    delay(5000);
  }
  Serial.println("[WIFI] Ligado com sucesso!");
}

void tocarNota(int freq, int duracao) {
  if (freq > 0) tone(BUZZER_PIN, freq, duracao);
  delay(duracao * 1.25);
  noTone(BUZZER_PIN);
}

void tocarMelodiaAlerta(int melodia) {
  if (!buzzerAtivo) {
    noTone(BUZZER_PIN);
    return;
  }
  if (melodia == 1) {
    // 1 - Sirene Rápida
    tocarNota(1200, 120);
    tocarNota(1800, 120);
    tocarNota(1200, 120);
    tocarNota(1800, 120);
  } else if (melodia == 2) {
    // 2 - Alarme Industrial
    tocarNota(650, 250);
    delay(80);
    tocarNota(650, 250);
  } else {
    // 3 - Bips Curtos
    tocarNota(2000, 90);
    delay(90);
    tocarNota(2000, 90);
    delay(90);
    tocarNota(2000, 90);
  }
}

void controlarAlerta(bool alerta) {
  if (alerta) {
    digitalWrite(LED_R, HIGH);
    digitalWrite(LED_G, LOW);
    tocarMelodiaAlerta(musicaAlerta);
  } else {
    digitalWrite(LED_R, LOW);
    digitalWrite(LED_G, HIGH);
    noTone(BUZZER_PIN);
  }
}

void setup() {
  Serial.begin(115200);
  while (!Serial && millis() < 3000);

  pinMode(LED_R, OUTPUT);
  pinMode(LED_G, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  noTone(BUZZER_PIN);

  tft.begin();
  tft.fillScreen(BLACK);
  tft.setTextColor(WHITE);
  tft.setTextSize(1);
  tft.setCursor(10, 10);
  tft.println("A Iniciar...");

  dht.begin();
  pinMode(MQ2PIN, INPUT);
  pinMode(LDRPIN, INPUT);
  pinMode(MQ4PIN, INPUT);

  tft.setCursor(10, 30);
  tft.setTextColor(YELLOW);
  tft.println("A ligar ao Wi-Fi...");
  ligarWiFi();
  tft.fillScreen(BLACK);

  controlarAlerta(false);
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) ligarWiFi();

  if (millis() - ultimoEnvio >= intervaloEnvio) {
    ultimoEnvio = millis();

    float tempDHT = dht.readTemperature();
    float hum = dht.readHumidity();
    int valorGas = analogRead(MQ2PIN);
    int valorLuz = analogRead(LDRPIN);
    int valorMq4Bruto = analogRead(MQ4PIN);
    int valorMq4 = map(valorMq4Bruto, 0, 1023, 0, 100);

    if (!isnan(tempDHT) && !isnan(hum)) {
      servidorOk = enviarParaServidor(tempDHT, hum, valorGas, valorLuz, valorMq4);
    } else {
      Serial.println("[ERRO] Falha na leitura do DHT22.");
    }

    atualizarOLED(tempDHT, hum, valorGas, valorLuz, valorMq4);
    controlarAlerta(alertaAtivo);
  }
}

void atualizarOLED(float t, float h, int g, int l, int mq4) {
  tft.fillScreen(corFundo);

  tft.fillRect(0, 0, 128, 18, alertaAtivo ? corAlerta : BLUE);
  tft.setTextColor(WHITE);
  tft.setTextSize(1);
  tft.setCursor(alertaAtivo ? 30 : 12, 5);
  tft.print(alertaAtivo ? "! ALERTA !" : "ESTACAO METEO");

  if (isnan(t) || isnan(h)) {
    tft.setTextColor(RED);
    tft.setCursor(10, 30);
    tft.print("Erro no DHT22!");
    return;
  }

  tft.setTextColor(corTemp);  tft.setCursor(5, 26);  tft.print("Temp: ");      tft.setTextColor(corTexto); tft.print(t, 1); tft.print(" C");
  tft.setTextColor(corHum);   tft.setCursor(5, 46);  tft.print("Humidade: ");  tft.setTextColor(corTexto); tft.print(h, 0); tft.print(" %");
  tft.setTextColor(corGas);   tft.setCursor(5, 66);  tft.print("MQ-2 (Gas): ");tft.setTextColor(corTexto); tft.print(g);
  tft.setTextColor(corLuz);   tft.setCursor(5, 86);  tft.print("Luz (LDR): "); tft.setTextColor(corTexto); tft.print(l);
  tft.setTextColor(RED);      tft.setCursor(5, 106); tft.print("MQ-4: ");      tft.setTextColor(corTexto); tft.print(mq4); tft.print(" %");

  tft.setTextColor(servidorOk ? GREEN : RED);
  tft.setCursor(5, 119);
  tft.print(servidorOk ? "Servidor: OK" : "Servidor: ERRO");
}

bool enviarParaServidor(float t, float h, int g, int l, int mq4) {
  if (WiFi.status() != WL_CONNECTED) return false;

  // Devolve o barramento SPI ao módulo Wi-Fi após desenhar no OLED
  SPI.begin();
  client.stop();
  if (!client.connect(servidor, 443)) {
    Serial.println("[ERRO] Falha ao estabelecer ligacao SSL.");
    return false;
  }

  // Corpo JSON exatamente como o server.js espera em POST /api/dados
  String json = "{";
  json += "\"temperatura\":" + String(t, 2) + ",";
  json += "\"humidade\":"    + String(h, 1) + ",";
  json += "\"mq2\":"         + String(g) + ",";
  json += "\"mq4\":"         + String(mq4) + ",";
  json += "\"ldr\":"         + String(l);
  json += "}";

  client.println("POST /api/dados HTTP/1.1");
  client.println("Host: " + String(servidor));
  client.println("Content-Type: application/json");
  client.print("Content-Length: ");
  client.println(json.length());
  client.println("Connection: close");
  client.println();
  client.print(json);

  bool statusOk = false;
  bool alerta = false;
  unsigned long inicio = millis();

  while ((client.connected() || client.available()) && (millis() - inicio < 15000)) {
    if (!client.available()) continue;
    String linha = client.readStringUntil('\n');
    linha.trim();

    String linhaLower = linha;
    linhaLower.toLowerCase();

    if (linhaLower.startsWith("http/1.1 200") || linhaLower.startsWith("http/1.0 200")) {
      statusOk = true;
    }
    if (linhaLower.startsWith("x-alerta:")) {
      alerta = linhaLower.endsWith("1");
    }
    if (linhaLower.startsWith("x-cores:")) {
      linha.remove(0, 8);
      lerCoresServidor(linha);
    }
    if (linhaLower.startsWith("x-buzzer:")) {
      linha.remove(0, 9);
      lerBuzzerServidor(linha);
    }
    if (linha.length() == 0) break;
  }
  client.stop();

  if (statusOk) {
    alertaAtivo = alerta;
    Serial.print("[OK] Dados enviados para /api/dados! Alerta: ");
    Serial.println(alerta ? "SIM" : "NAO");
  } else {
    Serial.println("[ERRO] Resposta invalida do servidor.");
  }
  return statusOk;
}