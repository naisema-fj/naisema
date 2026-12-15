# Language Buddy staging pilot

The Buddy is disabled in production and on the public staging host. It is reached
from the staging staff home and requires a signed-in, explicitly approved staff account. Use it for
private, non-commercial evaluation only.

## One-time staging setup

In Cloudflare, open the **naisema-staging** Worker (not naisema-production) and
add these bindings under **Settings → Variables and Secrets**:

| Name | Kind | Value |
| --- | --- | --- |
| BUDDY_PILOT_EMAILS | Secret | Comma-separated list of the approved testers’ existing staffing emails |
| BUDDY_OPENAI_KEY | Secret | Dedicated staging OpenAI key with Model capabilities Request access and a low spend cap |
| BUDDY_AZURE_KEY | Secret | Dedicated Azure Speech key for the Fijian-capable resource |
| BUDDY_AZURE_HOST | Secret | The resource's custom Azure host ending in .cognitiveservices.azure.com, without https or a path |

Store the hostname as a secret binding so a code deployment cannot drop a dashboard text variable.
Do not put these values in a commit, browser bundle, or transcript. The voice
and reply buttons stay inactive when the server credentials are unset; local
recording is still possible. The tester’s identity and keys are checked
only in the server. Speech requests are rate-limited by signed-in identity. The
pilot does not store the conversation or recording.

If a live reply fails to connect, **Check OpenAI connection** sends an unauthenticated GET from
staging. It sends no keys or content. A 401 is expected and confirms the endpoint answered.

## Smoke check after enabling

1. Signed out, the staff route redirects to sign-in. Public staging and
   production must return not found.
2. Sign in as an approved staging tester. No key input should appear.
3. Record a short Fijian turn, transcribe it, correct a misheard word, and send.
   Confirm one relevant reply appears and the Meta audio plays once ready.
4. Turn off read-aloud and send another turn. Confirm it stays quiet and Replay works.
5. Sign out and confirm requests are refused. Remove the staging pilot email list binding (and any legacy single-email binding) to disable requests immediately after evaluation.

The browser uses Meta's Fijian MMS text-to-speech model and publicly hosted
ONNX Runtime. [Model and licence](https://huggingface.co/facebook/mms-tts-fij);
[ONNX export](https://huggingface.co/willwade/mms-tts-multilingual-models-onnx).
The app does not send the key or recorded voice to either download host.

Do not grant administrative privileges merely to let a tester use the Buddy.
Only add staff accounts verified on the staging site and approved by the owner.
