# BC1 Control

A web page that controls Baseus Bass BC1 (PM153) earbuds over Bluetooth, without the Baseus app.

## Use it on iPhone

1. Install [Bluefy](https://apps.apple.com/app/id1492822055), a free browser with Bluetooth support.
   Safari has none.
2. Open the page in Bluefy.
3. Take both earbuds out of the case and close the Baseus app.
4. Select **Connect**, then **Bass BC1**.

It also works in Chrome and Edge on a computer with Bluetooth.

## What it does

- Shows battery and firmware.
- Sets the EQ preset, bass boost and low latency.
- Sets a custom EQ: 8 bands from 100 Hz to 10 kHz, from -6 to +6 dB.
- Applies a scene (Music, Game or Calls) with one tap. You can save your own settings to a scene.
- Sets the action for single press, double press, triple press, and press and hold, per earbud.
- Plays a sound to find an earbud.

It releases the earbuds when you leave the page. It cannot read a custom EQ from the earbuds. Write
down the values of a custom EQ from the Baseus app before you replace it.

## Privacy

The page has no server and no tracking. It stores only your scenes and your custom EQ, in
your browser. Its security policy blocks network requests from its code. Bluetooth works only after you select your earbuds.

## Credits

The protocol comes from [baseus-desktop](https://github.com/elaxptr/baseus-desktop). The custom EQ
bands were found with the notes of [PairFree](https://github.com/Omega-Destroyer/PairFree). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). This project has no link to Baseus.
