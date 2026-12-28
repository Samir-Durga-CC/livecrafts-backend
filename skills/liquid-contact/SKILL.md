---
name: liquid-contact
description: Build and audit a moving object's or creature's interaction with water in a Blender cinematic shot. Use for displacement, splitting waves, wet contact, foam and spray when physical response is needed.
---
# Establish real contact

Use the same trajectory and scale for the visible geometry and a closed reduced collider. Test exact transforms at entry, maximum speed and exit. A second manually timed trajectory risks detached splashes. Start with a small isolated bake in a new directory. Inspect the mesh, cache range, silhouette and actual render. A successful process exit alone is insufficient.

Read references/bake.md for a tested Blender 5.0.1 example and limits. Change its proxy, units, domain and timing together. Do not run downloaded auto-execution code. Preserve the editable solver source and cache or a runnable rebuild. If the solver fails, record the failure, then label any analytic approximation accurately.

1. Fit the simulation to the region affected by the body. Allow clearance for vertical jets, side waves and the entry path. Plot height percentiles and count vertices within one cell of each domain boundary. Check whether clipping or reflection is visible before accepting a bake.
2. Separate displaced liquid, distant ocean, staged crest extensions, shading and spray. Track which layer is simulated. Match height, orientation and velocity at the seam. Never infer adhesion, physical foam or surface tension from an opaque shader or white particles.
3. Load references/surface.md for the frame import and shader example. Use aeration cues from the available field. Height is a weak proxy, particularly for calm elevated surfaces. Prefer actual velocity and curvature if supplied. Keep particles coherent across time. Test earlier and later frames for popping.
4. Render identical frames with and without the simulated surface, leaving camera and supplemental layers fixed. Test missing cache frames and resume from saved images. Keep the previous version if added detail hides the focal feature. Record any clipping, remapping and unmodeled forces.
