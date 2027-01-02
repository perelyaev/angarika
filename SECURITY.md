# Security policy

## Reporting a vulnerability

Please do **not** open a public issue for a vulnerability or a suspected data
leak. Use GitHub's private vulnerability reporting in the **Security** tab of
[`perelyaev/angarika`](https://github.com/perelyaev/angarika/security/advisories/new)
and include:

- the affected package and version;
- steps to reproduce or a proof of concept;
- the expected impact;
- any suggested fix or mitigation.

If private reporting is unavailable, contact the maintainer privately through
GitHub ([@perelyaev](https://github.com/perelyaev)).

We aim to acknowledge reports within a few working days, investigate them and
agree on a disclosure timeline. Please give us a reasonable opportunity to
release a fix before publishing details.

## Scope

This policy covers the packages and source code in this repository. For
vulnerabilities in third-party dependencies, please report them to the
respective upstream projects and open an issue here only if Angarika needs to
adapt or pin its own dependency.

## Supported versions

Angarika is pre-1.0 for the core packages and uses independent versions for
official packages. Security fixes are prepared for the current release line;
older versions may need an upgrade. Always include the exact package versions
from `package.json` or `pnpm list` in a report.
