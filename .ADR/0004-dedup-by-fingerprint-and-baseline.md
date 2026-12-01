# 0004. Deduplication by procedural fingerprint and baseline

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-20

## Context

An error can show up thousands of times an hour and must be investigated only once.
When following a deploy, errors that already existed before it must not trigger investigations.
Deduplication runs on every tick, so it has to be cheap and deterministic.

## Decision

- **The fingerprint** is the SHA-256 of the pipeline's `dedup.fields`, the normalized message and the first N application stack frames without line numbers.
- **Normalization** removes UUIDs, long hex values, numbers, timestamps, IPs, emails, random-looking tokens and quoted strings.
- **Frames are read with per-runtime rules** in `src/main/dedup/frames/`, detected per frame:
  - **JVM:** strips the random part of generated classes (Spring CGLIB proxies, Hibernate, ByteBuddy, `$Proxy`, reflection accessors, lambdas) and skips proxy frames. Spring, Hibernate, Hikari, Jackson and the AWS SDK count as framework.
  - **Node.js:** strips the deploy path before `src`, `dist`, `build`, `lib` or `out`, build hashes and `async`. `node:`, `internal/` and `node_modules` count as framework.
  - **Generic:** only loses the line number. A new runtime is a new file with its own rules.
  - Why: in a Spring service, the same method appeared as `OrderControllerV1$$EnhancerBySpringCGLIB$$b835ea08` on one instance and `...$$6eb4d89c` on another. About a third of the signatures in a day differed only by that, and every deploy would bring known errors back as new.
- **Global uniqueness.** `fingerprint` is unique in `signatures`; because it includes service and environment, the same error in two services stays separate.
- **Baseline.** Activating a pipeline with `baseline` reads the window before the deploy and stores those signatures with `baseline = true`. They count occurrences but never trigger investigations.
- **Regression.** A resolved signature that shows up again becomes a `regression` and is investigated again.
- **Semantic deduplication** is left to Claude during the investigation, through `signature_search`.

## Alternatives considered

- **Embeddings and vector search.** Catches duplicates with different text, but needs a model and is not deterministic. Future work.
- **Datadog log patterns or Error Tracking.** Pattern grouping changes with the window, and not every service uses Error Tracking.

## Consequences

- Variable data that normalization misses creates separate signatures, so normalization rules need tests with real-world shapes.
- Changing normalization changes fingerprints, which requires reprocessing existing signatures.
