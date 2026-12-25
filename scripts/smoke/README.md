# Live smoke checks

Small scripts that call the real providers with your own keys. They are not part of the test
suite (tests never touch the network) and are meant to be run by hand after configuring `.env.local`
(`.env` is read too):

```
npm run smoke:live                                    # all of them
node --env-file-if-exists=.env.local scripts/smoke/<name>.ts  # one
```

Each script prints what it checked, skips providers that are not configured, and exits with a
non-zero status only when a configured provider misbehaves.
