# Shot card

Fill this before spending render time. The intervals below are narrative roles. Merge or rearrange them for the subject.

- Visitor goal and final action
- Approved subject features, scale cues, materials, silhouette and exclusions
- Dominant physical action, its cause and visible consequence
- Camera and lens behavior, near occluder, subject plane, distant depth cue
- Light source, what it reflects in, how the subject separates from the background
- Rest, anticipation, contact, peak detail, release and a stable landing
- For each important beat record normalized progress, camera, subject pose, secondary delay, text safe area, and reverse behavior
- Independent inputs and idle behavior, their limits and how they settle
- Working renderer, fallback, target bytes and measured time per representative frame

## Three examples with no external images

A jeweler wants visitors to inspect an engraving. Try grazing light revealing cuts against a black flag, or a macro rack focus following one stroke. A rain of sparkles hides the detail. Keep inspection under direct control and a static crop for reduced motion.

A tidepool exhibit wants visitors to observe a ray. Try a grazing underwater silhouette followed by a bank revealing gill slits. Use a wave along the pectoral fins, not the timing of a serpent spine. Keep fin motion on an idle clock and the guided camera on scroll. A surface breach requires a separate water test.

A ceramic studio wants visitors to choose a glaze. Compare a rotating pot reflecting a fixed strip light with a fixed profile and moving light. Preserve the differences in roughness. Settle on the same orientation for every selection. A wet-looking glaze alone does not require a liquid solver.

## Cost guard

Estimate total render time from a quiet frame, the busiest contact frame and the closest shot. Weight by the expected frame count in each section. Reserve separate time for bakes, failures, encoding and browser checks. Benchmark compute jobs individually before comparing performance.

## Local Phase 5 renderer

For watch, perfume, car, architecture or speaker briefs, the local creative engine in scripts/creative can turn a shot card into an editable study. From the backend root set B to the absolute Blender 5.0.1 executable path. Use a fresh job directory. Use one short brand and English brief per industry as in scripts/creative/briefs.json. Never pass generated Python to Blender.

1. Run `python3 scripts/creative/engine/direct.py brief.json --out job --stage preview`. Check plans.json for the matched words and mode. Inspect all three images per subject, especially silhouette, brand legibility, physical contact and clipping. Unknown subjects need a new rig.
2. After an explicit review run `python3 scripts/creative/engine/feedback.py job/plans.json watch reject preferences.json` or use keep and the appropriate id. Keep preferences per client. Pass `--memory preferences.json` to subsequent runs. A preference can change a close decision. Never infer approval from playback.
3. Rerun the same brief with `--stage all` and the same chosen memory. Verify job/site/index.html in Chrome forward, backward and at phone width. Record any mismatches before handoff. Local use only, with FFmpeg and Blender installed. Do not publish automatically.
