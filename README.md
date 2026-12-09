# pfodWeb / pfodProxy source repository V4.1.21

<p align="center">

![Europa](docs/Europa_md.jpg) &nbsp;&nbsp;&nbsp; ![WeatherStation](docs/WeatherStation_md.jpg)

</p>
<p align="center">

![fieldsSet](docs/crosshairWithPanel_md.jpg)

</p>

## What you need to download from here

**You don't need this entire repository.**

For a quick start download the raw [pfodWeb.html](https://github.com/drmpf/pfodWeb_src/tree/main/pfodWeb/pfodWeb.html) and open it in your web browser. 
That will let you run the Designer and chart streaming csv data or an existing csv data file.

To control/monitor your microprocessor you need to use the **pfodParser library** on the micro side. The pfodParser library includes 
a full working copy of pfodWeb with docs and extras. Download the pfodParser library, from [pfodParser.zip](https://www.forward.com.au/pfod/pfodParserLibraries/pfodParser.zip) 
or [github](https://github.com/drmpf/pfodParser/releases) or install via the Arduino Library manager. Then go to the pfodParser/pfodWeb directory and open pfodWeb.html in your web browser.

The pfodParser library includes [pfodParserCPP and pfodParserC libraries](https://www.forward.com.au/pfodpfod/pfodWeb/nonArduino/index.html) for non-Arduino based microprocessors. 
The pfodWeb Designer has the associated **Non-Arduino CPP Code** 
and **Minimal C code - Serial**  targets that generates the appropiate code.

## pfodWeb

pfodWeb.html V4.1.8+ is optimized for use by AI to design user interfaces. See AI Coding below.

pfodWeb.html implements the [pfod protocol](https://www.pfod.com.au/) and is a single web page containing a designer, code generator and client for controlling and monitoring any micro that has a Serial, BLE or WiFi — 
no app install, no internet, server access required. pfodWeb.html renders device-defined drawings, menus, 
and charts, and talks to devices via Serial, BLE and TCP/IP and HTTP, using the [pfodProxy](https://www.forward.com.au/pfod/pfodWeb/pfodWeb_startup.html) as a bridge if the browser
does not support the connection natively.

See [Comparison of pfodWeb with other remote-control tools](docs/Comparison.md) (Blynk, RemoteXY, Virtuino, Arduino Cloud, ESPHome, Node-RED, LVGL, Electric UI, etc.).

The designer / code generator includes pinouts for over 600 boards for connecting the controls directly to the board's I/O.

The [pfodParser library](https://github.com/drmpf/pfodParser) provides the device side support to display GUI's on pfodWeb.


pfodWeb is distributed, in the pfodWeb sub-directory of the pfodParser library, as a single, self-contained HTML file (all JS/CSS/fonts inlined) so it can be opened directly
 in an off-line browser. 
It can also be served from the microprocessor itself for complete off-line stand alone deployment.
  
There is also an Android client, [pfodApp](https://www.forward.com.au/pfod/index.html)  

**Breaking Change: When updating from pfodWeb V4.1.5 or below to V4.1.6 or above, save/export all dwgs first then update and reload from their files.**

## AI coding

***Note:*** This repository is **NOT** need for AI assisted user interface coding.  
Download the [pfodParser (github)](https://github.com/drmpf/pfodParser) library instead 
which includes the complete pfodWeb.html and its docs.  In the pfodParser library under ***pfodParser/pfodWeb/docs*** are
 three .md files for the AI assistant to consume.  

**pfodAI-guide.md** -- an guide for the AI assistant on how to turn a user's design request in to a UI.  
**pfodMenu_json-format.md** -- an AI guide on how to create valid json definitions for pfod menus.  
**pfodDwg_json-format.md** -- an AI guide on how to create valid json definitions for pfod drawings.  

Point the AI at those three files and describe the contents of the UI you want to build. Tell the AI to pause after each
interation so you can make your own edits/modification to the UI using pfodWeb's UI preview and editing capabilities.  
While the AI can create the general design, the fine adjustment to make it look just right are often easier done by hand
using the preview/edit features.  For changes that effect multiple items, use the pfodWeb editor to determine the exact
change required and then ask AI to implement it for the all the effected items. 

If you use Claude-in-Chrome, claude can drive
the entire interation from creating the json files to loading them into pfodWeb's desinger for you to preview.  Ask claude to generate code at each iteration.
The code generated contains a snapshot of the json files of the design at that stage.


## Designer Tutorials

pfodWeb includes a built-in Designer that lets you create menus and sub-meus of buttons, sliders, charts and interactive dwgs. pfodWeb charts include data logging and formatting options.   

- [Designing menus / sub-menus and charts](https://www.forward.com.au/pfod/ArduinoProgramming/DataDisplay/index.html) – uses Arduino UNO
- [Charting Streaming Raw CSV data](https://www.forward.com.au/pfod/pfodWeb/Charting/index.html) - no menu or pfodParser needed, uses Pi-Pico in examples, but also works with Arduino UNO or higher via Serial
- [pfodWeb Dwg Designer GUI Tutorials](https://www.forward.com.au/pfod/pfodWeb/Designer/index.html) - designs interactive GUI's, uses Arduino Mega or higher. The simple examples also work with Arduino UNO
- [pfodWeb UI Designer and Code Generator for Non-Arduino Microprocessors](https://www.forward.com.au/pfodpfod/pfodWeb/nonArduino/index.html) - for
 non-Arduino SDK frameworks

## Documentation

pfodWeb user documentation is in [`docs/`](docs/index.html):

- [pfodWeb User Guide](docs/pfodWeb-guide.html) — connecting, interface layout, toolbar, plotting CSV data.
- [pfodWeb Chart Mode Guide](docs/pfodWeb-chart-mode-guide.html) — chart display, raw message viewer, field customization.
- [pfodProxy Startup Instructions](docs/pfodProxyInstructions.html) - how to run pfodProxy on Windows, MacOS and Linux
- **pfodAI-guide.md**, **pfodMenu_json-format.md** and **pfodDwg_json-format.md** -- AI guides on how drive pfodWeb and create valid json definitions for pfod menus/dwgs.  
- [pfodWeb extraFonts Guide](docs/pfodWeb-extraFonts-guide.html) — adding font subsets without rebuilding.
- [Comparison](docs/Comparison.html) — pfodWeb vs. other Arduino remote-control approaches.
- [Arduino Example Sketches](examples/README.md) — the eight example sketches, which micros each compiles for, and how to connect to them.  The pfodParser library has examples for non-Arduino micros.
- [License](docs/pfodWeb_pfodProxy_License.html) / [Rust Third-Party Licenses](docs/RustThirdPartyLicenses.html)



## Repository Layout

| Path | Description |
|---|---|
| `pfodWeb_src/` | JavaScript/HTML/CSS source for pfodWeb. **Edit here** — never edit the built HTML files directly. |
| `pfodProxy_rs/` | Rust source for pfodProxy, the HTTP-to-device proxy (serial / TCP / BLE) that pfodWeb talks to for those connections. |
| `data/` | Compressed (`.gz`) files to be served from the microprocessor's file system for stand alone deployment. |
| `extraFonts/` | Optional supplementary font subsets (Cyrillic, Greek, etc.) loadable without rebuilding pfodWeb. |
| `variants/` | Board definitions (`arduino/`, `esp32/`, etc) for designer, bundled in pfodWeb.html by the build. |
| `docs/` | User guides and licensing documentation — see [docs/index.html](docs/index.html). |
| `examples/` | Arduino example sketches (Serial / BLE / TCP/IP / HTTP) that pfodWeb connects to — see [examples/README.md](examples/README.md). |
| `pfodWeb/` | The built pfodWeb.html and extraFonts. This is the same for all browsers and operating systems |
| `windows/`, `linux/`, `macOS/` | Platform-specific pfodProxy, produced by the build scripts below. |

## Building

There one build for `pfodWeb.html` that is common to all platforms:

Each platform also has a top-level build script that compiles `pfodProxy` (Rust).   

| Platform | Script | Output |
|---|---|---|
| all | `build-pfodWeb.bat / .sh` | `pfodWeb/` |
| Windows | `windows-build.bat` | `windows/` |
| Linux | `build-linux.bat` | `linux/` |
| macOS | `build-macOSApp.sh` | `macOS/` |

Building pfodProxy requires the [Rust toolchain](https://rustup.rs/) (`cargo`).  
The macOS build is packaged as an installable app. See the detailed [macOS install instructions](https://www.forward.com.au/pfod/pfodWeb/pfodProxy/macOS/allow-pfodProxy-macOS.html).

To build the device-served `data/` bundle (served from microprocessor itself for stand alone deployment).   
use `build_data.bat / .sh`  

## License

(c) Forward Computing and Control Pty. Ltd. See [docs/pfodWeb_pfodProxy_License.html](docs/pfodWeb_pfodProxy_License.html) for full terms; pfodProxy's third-party Rust crate licenses are listed in [docs/RustThirdPartyLicenses.html](docs/RustThirdPartyLicenses.html).
