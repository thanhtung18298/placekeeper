# Placekeeper

![Four caption lines. A red ribbon marks the line where the reader looked down.](docs/cover.png)

Live captions do not wait while you write. Placekeeper marks the line where you looked down and holds it until you look back.

It is for people who read captions and take notes at the same time, including Deaf and hard-of-hearing students.

[Watch the demo (83 seconds, no sound)](https://youtu.be/doLPXba1-ck)

## Run it

You need Node.js 22 or later, on Windows x64, Linux, or an Apple silicon Mac.

```
npm install
npm start
```

The install is large because the SmartSpectra SDK includes files for every platform.

- **Practice mode** needs no camera and no key. Hold the Down arrow key to act as if you are writing.
- **Camera mode** needs a webcam, an internet connection, and a [SmartSpectra API key](https://physiology.presagetech.com/auth/login). You can type the key in the app or set `SMARTSPECTRA_API_KEY`.

## How it works

1. You record two poses, twice each: reading the screen, and writing notes. This takes about 20 seconds.
2. The SmartSpectra SDK sends live face landmarks. Placekeeper turns four of them into a small description of head pose that ignores distance, position and head tilt.
3. Both poses drift when you shift in your chair, so Placekeeper follows them slowly. If it ever gets this wrong, press Space to say that you are reading.
4. When your pose moves toward "writing" for a third of a second, the current line gets a ribbon and the page stops moving. New captions still arrive below it.
5. When you look back, you start at the ribbon. Lines are marked as read at your chosen reading speed until you reach the live caption.

If you turn to the side or your face leaves the picture, Placekeeper holds your place. If the signal itself stops, it returns to normal captions, because no data does not mean that you looked away. It then tries to reconnect the camera.

## Caption sources

- A built-in sample lecture
- A `.vtt` or `.srt` file, played in real time
- A `.txt` file that another caption program adds lines to

Placekeeper does not turn speech into text.

## Accuracy test

In camera mode, **Test accuracy** asks you to look down and back ten times and counts the errors. It saves the scores, the timing and four head pose numbers per frame to `test-result.json`. It saves no video or landmarks.

## Camera and data

- The camera starts only after you agree. It stops when you leave the session, or after three minutes without captions or input.
- Placekeeper does not save or send video, landmarks or captions. A transcript is saved only when you choose **Save transcript**.
- The API key stays in memory and is not written to disk.
- The SDK processes video on this computer. It contacts Presage to check the key, register the device and download models. Those requests can be linked to the account that owns the key. Optional SDK telemetry is turned off with `enableTelemetry: false`.

## Limits

- It detects head pose, not eye movement. Looking down with only your eyes will not trigger it.
- It estimates reading progress from a set speed. It does not know which words you read.
- It is not a medical device.

## Tests

`npm test` covers pose detection, line keeping, and caption parsing.

## License

The code is MIT licensed. The SmartSpectra SDK has its own terms. The Atkinson Hyperlegible font license is in `app/fonts/LICENSE`.
