# GitHub

Saale reaches GitHub in one of two ways, and a workspace carries exactly one of
them at a time:

| Source         | What it is                                                                                                         | What it can reach                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| **GitHub App** | one app per instance, authorized per account, installed on the accounts and organizations that should be reachable | only where it is installed, and a single chat only its project's repository |
| **GitHub CLI** | the `gh auth login` the workspace already knows                                                                    | everything the account can see                                              |

The app is the narrower one: an installation is the ceiling GitHub enforces, an
installation token can be cut further per chat, and the workspace stores no
long-lived credential. The CLI login needs no setup at all, which is why an
instance that keeps it keeps working exactly as before.

## What an admin does once

### 1. Register the app

At <https://github.com/settings/apps/new> (or under an organization, if the
instance is meant to reach its repositories):

| Field                                          | Value                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Homepage URL                                   | the instance's public URL (`BETTER_AUTH_URL`)                                                                |
| Callback URL                                   | `<public url>/api/integrations/github/callback` — required by the form, unused: the sign-in is a device flow |
| **Enable Device Flow**                         | **on.** Without it GitHub answers `device_flow_disabled`                                                     |
| Request user authorization during installation | off                                                                                                          |
| Webhook → Active                               | off                                                                                                          |
| Setup URL                                      | `<public url>/api/integrations/github/installed` (see step 3)                                                |
| Redirect on update                             | on                                                                                                           |

Repository permissions — the rest stays "No access":

| Permission    | Level          | Why                                            |
| ------------- | -------------- | ---------------------------------------------- |
| Contents      | Read and write | clone, fetch, push                             |
| Pull requests | Read and write | open and read pull requests                    |
| Issues        | Read           | read a project's GitHub issues                 |
| Workflows     | Read and write | push a branch that touches `.github/workflows` |
| Actions       | Read           | watch a CI run and read its logs               |
| Checks        | Read           | the check badge on a branch                    |
| Metadata      | Read           | mandatory                                      |

An agent that files issues or comments on them needs **Issues: Read and write**:
read alone lets the issue rail read a repository and leaves `gh issue create`
refused.

Adding a permission to an app that already exists is **Update permissions** on
the app's settings, and then every installation has to approve the new set once.
Saale re-reads the app's permissions whenever the admin panel opens and whenever
the app credentials are saved, so its check catches up on its own — the
credentials do not have to be saved again.

Then generate a **private key** (a `.pem`, downloadable once) and a **client
secret**. The app id and the client id are on the same page.

### 2. Save it in Saale

**Admin → Settings → GitHub**: app id, client id, client secret, private key →
**Save and verify**. Saale signs a JWT with the key and reads `GET /app`, so a
wrong id or key is refused at the form instead of failing in the first chat. That
answer also carries the app's permissions, and the form says which of the ones
above it was registered without, with what each costs. The panel keeps checking:
it re-reads `GET /app` whenever it opens, warns about anything missing, and says
so plainly when nothing is. The secret and the
key are stored encrypted and never shown again.

The app can be switched off there without deleting it. Removing it deletes the
installations and every token an account authorized with it; the authorization
itself stays at GitHub, under "Authorized GitHub Apps".

### 3. Point the app's Setup URL at Saale

`<public url>/api/integrations/github/installed` is where GitHub sends the
browser after an installation or a change to its repository access. Nothing from
those query parameters is trusted — Saale re-reads the installations with the
account's own token. The route only drops the one-minute mark that holds a
re-read back, so the card shows the new repositories immediately.

## What an account does

**Settings → Integrations → GitHub → Connect GitHub**: a device code, typed at
`https://github.com/login/device`. Saale stores the user-to-server token (eight
hours, refreshed for six months of use) and lists the installations that account
may use.

**Install on GitHub** opens GitHub's install page, where the account and any
organization the account may install apps on are listed. **Install on another
account** beside the installation list starts that same page once an
installation already exists, and **Manage on GitHub** opens the installation's
own settings. The choice of repositories happens there, not in Saale: it is
GitHub's security boundary, and the app cannot install itself.

Once installed, the button beside an installation **shows what the installation
covers**, which is the ceiling GitHub enforces for every token Saale mints, and
links to GitHub's page where the set is changed.

The set is changed on GitHub rather than in Saale, and that is not an omission.
GitHub's two calls for it (`PUT`/`DELETE
/user/installations/{id}/repositories/{repo_id}`) refuse a repository the
installation does not already cover — with the app permission, an admin account
and the newest API version — so the only thing they can do is remove. A personal
installation cannot be extended over the API at all; the calls are documented as
organization-level. A picker that offered to add repositories would be offering
something GitHub answers with `403 Resource not accessible by integration`.

## What happens in a workspace

The account's choice is applied when the card is read, after a sign-in or
sign-out, and before a command that talks to a remote:

- **App source.** `~/.gitconfig` holds one credential helper for `github.com`
  (`~/.local/bin/saale-git-credential`), a token file lives at
  `~/.saale/github.json`, a `gh` shim at `~/.local/bin/gh` gives the agent's own
  `gh` the same token, and `gh` is signed out of the workspace so nothing answers
  beside it. The shim reads the token file for the commands GitHub attributes to
  their author, so what a chat creates belongs to the person.
- **CLI source.** Those three are removed; `gh`'s own login, which Saale never
  touches, is what commands use.

A project's **issue rail and issue triage** read GitHub's API with whichever
credential the account has: the app's user token when the app is the source, the
account's own `GH_TOKEN` variable, or the token of the workspace's `gh` login.
A public repository also answers without one; a private repository needs one of
those credentials to reach it.

In a **coder chat** Saale mints an installation token with the chat's
permissions (`contents`, `pull_requests`, `workflows` write, `actions` and
`checks` read) and puts it in the command's `GH_TOKEN`, which both the git
helper and the shim prefer. The ask is trimmed to what the app holds: a missing
permission is logged and left out instead of costing the chat its credential. A
stored set that does not cover the ask is checked against `GET /app` once (at
most one read per few minutes), and a mint GitHub refuses with 422 is retried
once with the app's current permissions. The installation is the one for the
repository's owner today: a checkout keeps the remote URL it was cloned with,
and GitHub redirects git over a move, so the owner is read from GitHub before
an installation is picked. The installation token is a token of the app, so
the shim hands the token file to the `gh` commands GitHub attributes to their author. The token is the installation's, not one repository's: a change leaves
the repository it started in — a branch on a fork, a pull request against the
upstream it was forked from, a second repository read on the way — so the ceiling
is whatever GitHub approved for this account, and a push anywhere else is refused
by GitHub.

A chat that works outside a GitHub repository — a plain chat, or a project whose
remote is not on github.com — carries the person's own authorization, which
reaches every repository the app is installed on. Nothing app-specific is added
when the account has no app, no installation for the repository's owner, or a
source that is not the app; the workspace's own credential answers as before. A
repository the installation does not cover is not in the token either — GitHub
refuses that push, and Saale writes the reason to the log next to it.

The queries Saale makes itself (the issue rail, the release lookup) and the git
actions the panel runs ask the same resolver for a token, so they follow the same
source and precedence.

What that reach costs is worth naming: a chat that reads hostile text — an issue
body, a pull request comment, a fetched page — can be steered into pushing to any
repository the installation was granted, not only the one it works in. The
installation's set is the boundary that holds; nothing inside Saale is narrower.

That boundary holds for the commands Saale starts, and it is worth saying plainly
where it stops: the workspace keeps a token file (the account's own token) so a
terminal and `gh` work outside a chat, and that file is readable from inside the
workspace. An agent that goes looking for a second credential will find one. The
chat's token is therefore a permission boundary, not a sandbox.

Tokens live one hour and are cached until a minute before they expire; an
installation token keeps working until then, even after a repository is removed
from the installation, because GitHub does not revoke installation tokens when an
installation shrinks.

### Instance-wide setting

`admin.githubMethod` decides what the instance offers: `choice` (default, both),
`cli` (only the CLI, the app is not offered) or `app` (only the app — a CLI login
found in a workspace is removed rather than adopted). An instance set to `app`
without an app saved keeps the permissive behaviour and warns; `admin.githubMethod`
is read on every reconcile, so changing it takes effect at the next read.

## When something does not work

| What you see                                     | Why                                                                    | Fix                                                          |
| ------------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `GitHub refused these credentials` when saving   | app id and key do not belong together, or the key was truncated        | paste the whole `.pem`, including the BEGIN/END lines        |
| `The private key could not be read`              | the pasted key is not a PEM file (both PKCS#1 and PKCS#8 are accepted) | download it again from the app's settings                    |
| The card says `Not installed on any account yet` | authorization succeeded, installation did not                          | open the install page and pick repositories                  |
| A push fails with `403` in a chat                | the installation does not cover that repository                        | add it on GitHub, under the installation's repository access |
| Commands use the old login after switching       | the reconcile is throttled to a minute                                 | read the card again, or wait a minute                        |
| An organization's repositories are missing       | the app is installed on the account, not on the organization           | an owner installs it on the organization                     |
| The card says the chosen CLI login is gone       | the account picked the CLI and the workspace has no login              | app authorized and installed takes over; else connect again  |

## Several accounts on one instance

The app belongs to the instance; the connection belongs to the person.

| Where                      | What                                                     |
| -------------------------- | -------------------------------------------------------- |
| `GithubApp`                | the credentials an admin saved, shared by every account  |
| `GithubInstallation`       | one row per installation on GitHub, whoever installed it |
| `GithubUserToken`          | each account's own authorization (8 h, refreshed)        |
| `GithubInstallationAccess` | which installations one account may use                  |
| `AppSettings.githubSource` | per account: `""`, `app` or `cli`                        |

So a second account uses the same app without any admin work: it connects in
_Settings → Integrations → GitHub_, authorizes the app with its own GitHub
login, and sees the installations GitHub says it can reach — its own, and those
of organizations it is a member of. An installation on somebody else's personal
account stays invisible, because GitHub does not grant it.

Two things decide what a stranger gets:

- **“Any account”** at app registration. On “Only this account”, other accounts
  can authorize the app but cannot install it, so they reach no repository.
- **Who installs it, sets the ceiling.** The installer picks the repositories
  (or grants all), and that set is what every chat of theirs may reach: Saale
  narrows to the chat's permissions, not to its repository. Changing the set
  later needs admin access on the repository, which is why a plain member cannot
  change it — the card only points at GitHub's page.

Signing one account out removes only its own token and access rows; the
installation stays, because another account may still use it. Deleting the app
in the admin panel removes everything.

Once one account has authorized the app, the admin panel drops its "Setup steps"
button: registering the app again is not what a second account needs, and the
wizard's first step would only repeat it. The route for a further account is the
one above — it connects in _Settings → Integrations → GitHub_ and installs the
app itself. Removing the app brings the steps back, since that is when a new one
has to be registered.

## Who appears on GitHub

An installation token authenticates the _app_, so anything created with it and
carrying no author of its own reads as `<slug>[bot]` — a pull request with the
bot as author, a push in the repository's activity named after the app. Two
things keep the person in the history:

| Where                        | What                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| the workspace's `.gitconfig` | `[user]` is the connected account and its `users.noreply.github.com` address, so both the author and the committer of a commit are the person |
| `gh` commands that create    | `pr create`, `issue create`, `pr comment`, `pr review`, `release create` and their edit and close verbs run with the account's token          |

The panel's **Open pull request** button runs `gh pr create` with the account's
token through `resolveGithubUserEnv`, and the workspace's `gh` shim does the same
for the commands an agent runs itself, so both answer with the same author.
Creating an issue and commenting on one asks GitHub for `Issues: Read & write` on
the app; with read only, GitHub refuses those two.

Everything else in a chat keeps the installation's token, so a push is limited by
what GitHub approved for the installation, not by the chat's own repository. The
attributed commands are the exception: they carry the account's token, which
reaches every repository the app is installed on for that account.
