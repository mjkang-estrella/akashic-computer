# What the evidence means

Judgment the code cannot state for itself. Behavior, limits and schedules are in the code and its tests.

## Catalog

- Hugging Face metadata is input, not truth. Uncertain fields keep an explicit confidence state rather than being normalized silently.
- Akashic does not host weights or run benchmarks. It organizes published evidence and keeps its provenance.
- "Official vLLM recipe" and "Official SGLang recipe" mean only that the upstream project publishes the recipe. No recipe match means unverified, not unsupported. The upstream recipe stays the source for topology and workload details.
- Model introductions are paraphrased and cite an immutable source revision.

## Memory

- A total memory budget says nothing about device count, per-device memory, interconnect, runtime support or offloading, so no budget yields a confirmed-fit verdict. A 60 GB budget does not create a 60 GB GPU.
- A hypothetical precision scenario does not imply an exact artifact.

## Deployment comparison

- Optional, and subordinate to neutral discovery: no universal quality score, no confirmed-fit badge, no duty to benchmark every quantization.
- By the owner's decision it relies on available KLD / Top-1 agreement and published base-model capability evidence. Automated benchmark jobs, exhaustive quantized evaluations and arbitrary controller commands are deferred.
- Base-model capability is creator evidence, never a test of the selected quantization. KLD is not an intelligence percentage.
- Alignment is descriptive, not a significance test. Numeric sorting does not establish causality, and a gap of a percent or two between single trials establishes no winner.
- Real device records are never bundled as fixtures or public seeds, and never loaded into the preview harness. Fixture numbers are regression expectations, not evidence about a device.

## Open follow-ups

- Explain evidence detachment beside the computer-replacement action.
- Make fidelity alignment stricter when only one record supplies a protocol id or sample count.
