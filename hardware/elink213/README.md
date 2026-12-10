# ELINK213 hardware ports

The OM6626 ports share the existing 250 × 122 application, BLE settings, clock, image store and updater. The release builder consumes the classic ELINK213 project, its build tools, the OnMicro SDK 1.0.4316 and the ELINK42 SDK build helpers. These are external build inputs. The checked-in programs use the original Windows project layout. The release builder writes local site output to `build/pages-zkc21v-compat`, a staging copy of the Pages console.

ZKC21B uses the four-colour panel profile identified as JD79651 in the original controller app. The reference BE4 application selects model 0x16, a packed 128 × 250 transfer with a 122-column visible viewport. RAM contains four two-bit pixels per byte, MSB first, with codes 0 black, 1 white, 2 yellow and 3 red. The panel uses its own full-colour refresh waveform. SPI driver tests exercise the physical data stream in an emulated MCU. The reference app's four colours were confirmed on the user's board; physical orientation, colour and timing with this port still require hardware confirmation.

Hardware status codes are 1 for ZKC21V OM6626, 3 for ZKC21S DA14585 and 5 for ZKC21B OM6626. Code 2 is reserved for ZKC21V GR5513. The two OM6626 update receivers use distinct embedded identifiers to prevent cross-installation. Wired images, vendor SDK binaries and user device dumps are excluded from this repository.
