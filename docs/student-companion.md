# Student checkout on a prepared device

## For students

1. Sign in and verify your university email. Portkey creates your student pass automatically and saves it in this browser. Save an encrypted backup before switching browsers or clearing site data.
2. Connect your Preprod wallet. Select the student ticket and **Continue purchase**. Check the wallet and tier carefully. The Midnight permit is limited to one per student per event, even if you later decline payment.
3. If a **Portkey Student** window opens, check that the site and six-character label match the checkout you started. Choose **Allow** to continue or **Cancel** to stop. There is nothing to type. Ignore unexpected prompts.
4. Wait for the eligibility check. Review the wallet signature request and payment separately. Check **Passes** after the purchase confirms.

Use the original browser profile and site address. Switching between `localhost` and `127.0.0.1` changes browser storage. To recover a pass, select **Verify university status** and restore the encrypted backup or original private `.secret` file. Keep the pass and passphrase private. Portkey cannot recreate a lost pass from an email address.

## For the demonstration operator

The current integration requires a trusted Linux or WSLg desktop on the student's computer. A phone visiting a site on another computer cannot use that computer's loopback prover. Keep the student service separate from the API, issuer and Cardano relayer.

Use the existing Ledger 9 node and indexer, compiled contract assets, and dedicated student proof server 9.0.2. The issuer runs its own prover. Use the same OS account and home directory as other processes using the local development fee wallet so that the fee-wallet lease covers the companion too.

From the repository root in a separate terminal, verify the prover and start one student companion. On upgrade, wait for active requests to settle and stop the old companion first.

```bash
curl -fsS --max-time 5 http://127.0.0.1:16300/version
bash apps/backend/scripts/start-demo-student.sh
```

The demo launcher selects the local fee wallet and node/indexer ports from the protected UniHack candidate. Other deployments can use `npm --prefix apps/backend run student:companion` with an isolated student environment. Configure the local fee wallet and ports there. Keep issuer, relay, payment and SMTP credentials out of the student process.

Check the desktop has a working local display and `/usr/bin/zenity`. The desktop dialog defaults to cancel and times out after one minute. Use this read-only check in another terminal.

```bash
curl -fsS --max-time 5 -H 'Origin: http://localhost:3000' http://127.0.0.1:16301/health
```

Require `configured`, `originAllowed` and an `approvalInstanceId`. Health indicates companion configuration only. It cannot confirm proof generation, wallet funding or ledger finality. If the window fails to open, check the desktop and browser permission for local network access. An older companion or headless terminal cannot approve a new browser. Never share a token or student file to work around a connection error.

## Consent and recovery

- The companion listens only on `127.0.0.1` and checks the Host and allowed Origin. Default browser origins are `http://localhost:3000` and `http://127.0.0.1:3000`. Trust the local process occupying the companion port and the code served from the allowed web origin.
- Checkout sends a fresh token digest and the current companion instance ID to `POST /v1/pair`. Only an explicit desktop approval authorizes the digest. There is one outstanding prompt and a limit of four prompts per minute. The permanent operator token stays out of the browser and startup output.
- The companion checks the origin and token for each permit request. Grants live in memory for up to an hour and disappear on companion restart. The browser keeps the temporary token in tab session storage for the current account, clears it on logout and checks for a new companion instance. The private pass itself persists in browser local storage. Use a trusted profile.
- The secret goes to the approved loopback companion for proof generation. The dedicated local prover handles private proof inputs. The platform API receives the public commitment, permit ID and wallet proof. Device consent allows a Midnight claim. Cardano still requires explicit wallet signatures.
- If checkout is interrupted, retry from the same account, wallet, tier and browser. Keep pending transaction data. Check an uncertain transaction before any resubmission. See [permit recovery](funded-demo.md#optional-cli-recovery) and [Cardano recovery](cardano-preprod.md#purchase-confirmation-and-recovery).
