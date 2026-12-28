---
name: living-creature
description: Animate a creature or mascot as a responsive 3D subject with gaze, respiratory motion, blinks, wind, emotion and articulated body movement. Use when the subject should react to the visitor even at rest.
---
# Build a performance rig

Identify anatomy first. A fish ventilates differently from a mammal. Choose only relevant channels. Start with a neutral, readable pose and decide which surfaces slide, stretch or remain rigid. Inspect profile, front and three-quarter views. Test the most difficult turn before building fine detail.

Load references/response.md for a portable, tested timing core. Map normalized semantic inputs to named rig controls. Keep three clocks separate. Scroll chooses the shot, elapsed seconds drive breathing and blinks, and transient intent drives reaction and recovery. Pause and reduced motion override all three. At rest leave small secondary movement, avoiding a uniformly pulsing silhouette.

- Anchor pupils in the local eye plane. Clamp gaze to the opening. Move lid and brow on separate channels. Verify that anger still reveals the pupil and the lower teeth stay connected to the jaw.
- Expand the rib cage around a local centerline with the spine length preserved. Delay throat and operculum motion. Tie opening to respiratory phase plus bounded input. A rigid mesh scaled about world origin will drift.
- Interpolate station weights along the spine. Apply axial rotation around the local tangent. Apply the same transform to attached scales and limb roots. Delay thin appendages and increase their flexibility toward the tip. Test zero wind and combined turn plus gust.
- Make anger a change of pose, attention and breathing rate with a defined recovery. Color is secondary. Provide equivalent touch and keyboard actions. Keep tap, drag, sustained mode and release distinct.

Load references/webgl.md for the Tideborn shader and controls when implementing a WebGL encounter. Its packed mesh and tags are asset-specific. Adapt the binding to the new anatomy. Do not invent a model if none is available. Inspect actual frame cadence and memory before adding detail. Test each channel alone and the extreme combinations, log failures and retain a still or playable film when live rendering fails.
