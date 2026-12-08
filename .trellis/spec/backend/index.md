# Backend Development Guidelines

> Best practices for backend development in this project.

---

## Overview

This directory contains guidelines for backend development. Fill in each file with your project's specific conventions.

---

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Account Verification](./account-verification.md) | Transient inputs, account locks and unsaved continuation | Implemented contract; base/adapter integration required |
| [Directory Structure](./directory-structure.md) | Module organization and file layout | To fill |
| [Database Guidelines](./database-guidelines.md) | ORM patterns, queries, migrations | To fill |
| [Error Handling](./error-handling.md) | Error types, handling strategies | To fill |
| [Quality Guidelines](./quality-guidelines.md) | Code standards, forbidden patterns | To fill |
| [Logging Guidelines](./logging-guidelines.md) | Structured logging, log levels | To fill |
| [Notification Delivery](./notifications.md) | Encrypted channels, safe alerts and scheduled summaries | Implemented |
| [Adapter Verification](./adapter-verification.md) | One-shot answers, public widget metadata and diagnostic masking | Documented |
| [Account Operations](./account-operations.md) | Account locks, validation, credential checkpoints and durable saves | Defined |
| [Hosted Delivery](./hosted-delivery.md) | Node/Vue hosted checks, packaging and exact-commit integration evidence | Defined |
| [Panel Authentication](./panel-auth.md) | OIDC sessions, administrator grants and isolated workspace lifecycle | Defined |

## Quality check

For account or storage changes, trace the full route → Engine → adapter → Store path against [Account Operations](./account-operations.md). For adapter changes, also review [Adapter Verification](./adapter-verification.md), including initial/pending OTP and success-only cleanup. Run syntax checks, node:test, the Vue build, browser tests where present, Docker smoke tests and packaging only through GitHub-hosted Actions. Read failures with gh; a successful old head does not validate a later change.

---

## How to Fill These Guidelines

For each guideline file:

1. Document your project's **actual conventions** (not ideals)
2. Include **code examples** from your codebase
3. List **forbidden patterns** and why
4. Add **common mistakes** your team has made

The goal is to help AI assistants and new team members understand how YOUR project works.

---

**Language**: All documentation should be written in **English**.
