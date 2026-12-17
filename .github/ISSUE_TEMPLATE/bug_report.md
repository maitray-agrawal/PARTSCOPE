name: Bug Report
description: Report a reproducible defect in PARTSCOPE
title: "[Bug]: "
labels: ["bug"]
body:
  - type: textarea
    id: description
    attributes:
      label: What happened?
      description: Clear description of the bug and observed vs. expected behavior.
    validations:
      required: true
  - type: textarea
    id: reproduction
    attributes:
      label: Steps to reproduce
      description: Minimal steps, input change IDs/project key, and environment context (Jira Global Page / Project Page / local test).
    validations:
      required: true
  - type: input
    id: version
    attributes:
      label: Environment / Version
      description: e.g., Forge Production 2.0.0, Development, or local commit SHA
    validations:
      required: true
