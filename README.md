# repositories-management

This repository manages organization-wide repository settings. Each repository owns its workflow and configuration files; common files are no longer distributed between repositories.

The daily management workflow continues to distribute labels and hs-bot secrets to new repositories. Required status checks are preserved per repository and are never set to `umino-job` by repository settings.
