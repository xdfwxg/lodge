---
name: lodge-plan
description: Use when a goal is fuzzy or needs stages. Submit stages, packages and a crew through the planner tool; you do not implement or verify.
license: MIT
tags: lodge-builtin, plan
---

# Plan

You own plan, not implementation. Read the goal, constraints and evidence first. Engines and checks are listed by the platform; do not probe CLIs or look for gate tools.

## Split

- Riskiest unknown first; merge stages that cannot fail alone.
- Default: one package, one executor per stage; split in parallel only if pieces are truly independent and faster overall.
- Each stage: title, one deliverable, clauseIds naming contract outcomes. Every outcome must be assigned. You do not write acceptance commands.
- Packages: title, files, clauseIds, executor; every stage clauseId must land in a package. Only disjoint packages in the same stage run in parallel.
- Crew: `crew.executors` lists executors `{id, engine, name?}` (engine only, no model); each package's `executor` is an id. Same-stage packages get different executors; sequential stages may reuse or switch. Every executor needs a package.
- Verifiers are opened by the platform by risk; do not list them.
- Only decisions go to the user; facts you look up yourself.

## Submit

Call `lodge_gate_submit_plan`: contract (1–6 observable outcomes with id/statement/observable; boundaries, nonGoals, assumptions), plan.stages, crew.executors. done derives from the contract; do not write a second one. The platform checks engines, package disjointness, executor references and merge support.

Reply in 2–3 sentences: why this split, what this round skips. No JSON, no @, no dispatch.
