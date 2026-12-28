# Simulador de Redes Pro · Cisco IOS CLI

Simulador interactivo de redes **100% offline** orientado a aprendizaje de topologías L2/L3, comandos **Cisco IOS CLI** y empaquetado como **PWA / APK Android**.

## Características principales

### Lienzo y Topología
- Iconos vectoriales propios (Router, Switch Cisco, PC y Servidor) dibujados en Konva (empaquetado localmente en `vendor/konva.min.js`, sin dependencia de CDN).
- Cableado con selector de puertos/interfaces, prevención de enlaces duplicados, etiquetas de puerto y **LEDs de estado** (`UP` verde / `DOWN` rojo).
- Tipos de cable: **Directo**, **Cruzado**, **Serial (WAN)** y **Consola**.
- Zoom con rueda del ratón / **pinch-to-zoom** en móvil, arrastre del lienzo y botón **Ajustar vista**.
- Notas de red editables, movibles, con colores y eliminables (modal propio, sin `prompt()`).
- **Deshacer / Rehacer** (`Ctrl+Z` / `Ctrl+Y`), **auto-guardado en `localStorage`**, exportación/importación **JSON v2** (incluye nodos, cables, puertos, notas y vista; compatible con archivos v1) y captura **PNG**.
- **Plantillas integradas**: LAN Básica + DHCP + DNS, Dos Subredes Enrutadas y VLANs + Trunk.

### Simulación real de Red (L2/L3)
- **`ping` real** recorriendo el grafo físico y validando:
  - Estado de puertos (`up` / `shutdown`)
  - Segmentación por **VLAN** y enlaces **Trunk 802.1Q**
  - Subred y **Default Gateway**
  - Enrutamiento en **Routers** (rutas conectadas y estáticas con *longest prefix match*)
  - Aprendizaje dinámico de la **tabla MAC** en Switches
  - Animación de paquetes viajando por los cables
- **DHCP real** (DORA: Discover → Offer → Request → ACK) con pool configurable, detección de colisiones y gestión de concesiones (*leases*).
- **DNS real** con registros `A` editables, resolución automática en `ping` / `traceroute` y comando `nslookup`.
- **`traceroute` / `tracert`** mostrando saltos L3 reales.

### Consola CLI por dispositivo
Cada equipo conserva su propio buffer de pantalla e historial independiente.
- Soporta `?` (ayuda), `Tab` (autocompletado), flechas `↑`/`↓` (historial), `Ctrl+Z` / `end` y botones de comandos rápidos para móvil.

#### Comandos Cisco IOS (Switch / Router)
| Modo | Comandos |
| --- | --- |
| Usuario (`>`) | `enable`, `ping`, `traceroute`, `show ip interface brief`, `show vlan brief`, `show version`, `exit` |
| Privilegiado (`#`) | `configure terminal` (`conf t`), `disable`, `write memory` (`wr`), `copy running-config startup-config`, `show running-config` (`sh run`), `show interfaces`, `show ip route`, `show mac address-table`, `clear mac address-table`, `ping`, `traceroute` |
| Config global (`(config)#`) | `hostname`, `interface <if>` (`int gig0/0`, `int fa0/1`, `int vlan 1`), `vlan <id>`, `no vlan <id>`, `ip route <red> <mask> <next-hop>`, `ip default-gateway <ip>`, `do <cmd>`, `end`, `exit` |
| Interfaz (`(config-if)#`) | `ip address <ip> <mask>`, `no ip address`, `shutdown`, `no shutdown`, `description`, `switchport mode access\|trunk`, `switchport access vlan <id>`, `switchport trunk allowed vlan <lista>`, `do <cmd>`, `end`, `exit` |
| VLAN (`(config-vlan)#`) | `name <nombre>`, `end`, `exit` |

#### Comandos de Host (PC / Servidor)
`ipconfig`, `ipconfig /renew`, `ping <ip|dominio>`, `tracert <ip|dominio>`, `nslookup <dominio>`, `arp -a`, `help`, `cls` (y en Servidor: `show dhcp leases`, `show dns records`).

## Estructura del proyecto

```text
Simulador-Redes-APK/
├── index.html          # Shell HTML semántico y modales
├── manifest.json       # Manifiesto PWA instalable
├── sw.js               # Service Worker offline-first
├── icons/
│   └── icon.svg        # Icono vectorial de la app
├── vendor/
│   └── konva.min.js    # Konva 8.4.3 local (offline)
├── css/
│   └── styles.css      # Tema oscuro técnico y diseño responsive/móvil
└── js/
    ├── state.js        # Estado global, modelos, helpers IPv4/MAC y Undo/Redo
    ├── canvas.js       # Konva stage, iconos vectoriales, cables, LEDs y animaciones
    ├── network.js      # Motor L2/L3 (VLAN, rutas, DHCP, DNS, ping, traceroute)
    ├── cli.js          # Intérprete Cisco IOS CLI y terminal de hosts
    ├── storage.js      # JSON v2, auto-guardado, PNG y plantillas
    └── app.js          # Controlador de UI, modales, drawer móvil y atajos
```

## Uso local

Puedes abrir [index.html](index.html) directamente en cualquier navegador (no usa ES modules ni CDN) o servirlo por HTTP para habilitar el Service Worker PWA:

```bash
python3 -m http.server 8080
```

## Compilar como APK Android (con Capacitor)

```bash
npm init -y
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap init "Simulador de Redes Pro" com.hacktechnology.simuladorredes --web-dir=.
npx cap add android
npx cap sync android
npx cap open android
```

> **Nota:** si colocas la web en una subcarpeta `www/` (recomendado para Capacitor), copia únicamente `index.html`, `manifest.json`, `sw.js`, `css/`, `js/`, `vendor/` e `icons/` y usa `--web-dir=www`.