# repositories-management

## Common file distribution

A repository can own its common files by setting the Actions repository variable `COMMON_FILES_IN_REPOSITORY` to exactly `true`. The distribution job then leaves that repository's common files unchanged and does not create a pull request for them.
