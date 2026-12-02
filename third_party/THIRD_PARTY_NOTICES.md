# Third-party notices

Lodge bundles or derives from these projects. The full license texts travel
with the packaged app under `licenses/` and `runtimes/`.

- OpenMausBot — Apache-2.0. The macOS sandbox rules in `base-rs/src/sandbox/`
  were derived from its bot-box implementation. No other code is used. See
  `OpenMausBot-LICENSE.txt` and `OpenMausBot-NOTICE.txt`.
- anthropics/sandbox-runtime — Apache-2.0. The explicit Mach / sysctl /
  IOKit rule lists in `base-rs/src/sandbox/seatbelt.rs` were derived from its
  macOS profile. No source code is bundled. See `sandbox-runtime-NOTICE.txt`.
- Pi — MIT. Bundled agent runtime. See `pi-LICENSE.txt` and the copy beside
  the runtime binary.
- DS-Bot — Apache-2.0. The island's original capsule and spring idea started
  here. Lodge now owns and maintains the rewritten island module. See
  `DS-Bot-LICENSE.txt`.
- React and React DOM — MIT. Bundled into the UI build.
- react-markdown, remark-gfm, unified and their dependencies — MIT.
- yaml — ISC. Bundled as a runtime dependency.

Lodge itself is MIT; see `LICENSE`.
