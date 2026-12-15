const el = (id) => document.getElementById(id);
let voiceState = "not ready",
  voiceWorker = null,
  voiceSeq = 0,
  voiceLoad = null,
  playingReply = false;
const voicePending = new Map();
const beach = "Au a lako ki baravi kei na noqu vuvale.";
const serviceReady = document.body.dataset.ready === "ready";
let history = [],
  pending = null,
  media = null,
  recorder = null,
  timer = null,
  _heldAudio = null,
  playUrl = "",
  recordUrl = "",
  voiced = "",
  current = "",
  busy = false;
const say = (t) => (el("status").textContent = t);
const micNote = (t) => (el("micStatus").textContent = t);
async function call(path, data) {
  if (!serviceReady && path !== "/connection-check")
    throw Error("Staging is waiting for its server credentials. No key entry is needed on this page.");
  const transcribing = path === "/transcribe";
  const r = await fetch(`/admin/language-buddy${path}`, {
    method: "POST",
    headers: { "Content-Type": transcribing ? "audio/wav" : "application/json" },
    body: transcribing ? data : JSON.stringify(data),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(65000),
  }).catch(() => {
    throw Error("Could not reach the Buddy. Check your connection or sign in again.");
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || typeof j?.text !== "string")
    throw Error(j?.error || "The Buddy could not finish that step. Please try again.");
  return j;
}
el("connectionCheck").onclick = async () => {
  const button = el("connectionCheck");
  const result = el("connectionResult");
  if (button.disabled) return;
  button.disabled = true;
  result.textContent = "Checking the staging connection…";
  try {
    result.textContent = (await call("/connection-check", {})).text;
  } catch (error) {
    result.textContent = error.message;
  } finally {
    button.disabled = false;
  }
};
async function status() {
  const j = { voice: voiceState };
  el("connection").textContent = serviceReady
    ? "Speech and replies are configured on staging."
    : "Staging still needs server credentials. Recording works locally, but transcription and replies aren’t available yet.";
  el("voiceStatus").textContent = {
    ready: "Ready",
    loading: "Loading…",
    failed: "Could not start. Retry or use text.",
    "not ready": "Not loaded",
  }[j.voice];
  el("prepare").disabled = j.voice === "ready" || j.voice === "loading";
  return j;
}
function next(t) {
  el("nextStep").textContent = t;
}
function busyOn(b) {
  busy = b;
  el("send").disabled = b || !serviceReady;
  el("reset").disabled = b;
  el("transcribe").disabled = b || !pending || !serviceReady;
  el("replay").disabled = b || !current || playingReply;
}
function bubble(role, text) {
  el("empty")?.remove();
  const p = document.createElement("p");
  p.className = `bubble${role === "user" ? " mine" : ""}`;
  const s = document.createElement("span");
  s.textContent = role === "user" ? "You" : "Language Buddy";
  p.append(s, document.createTextNode(text));
  el("chat").append(p);
}
function fromVoice(type, text) {
  if (!voiceWorker) {
    voiceWorker = new Worker("/admin/language-buddy/tts.js");
    voiceWorker.onmessage = ({ data }) => {
      const p = voicePending.get(data.id);
      if (!p) return;
      voicePending.delete(data.id);
      clearTimeout(p.timer);
      data.ok ? p.ok(data.audio) : p.bad(Error("Meta voice could not finish. You can still read the reply."));
    };
    voiceWorker.onerror = () => {
      for (const p of voicePending.values()) {
        clearTimeout(p.timer);
        p.bad(Error("Meta voice could not start."));
      }
      voicePending.clear();
      voiceWorker.terminate();
      voiceWorker = null;
      voiceState = "failed";
      status();
    };
  }
  return new Promise((ok, bad) => {
    const id = ++voiceSeq;
    const timer = setTimeout(() => {
      voicePending.delete(id);
      bad(Error("Meta voice timed out. Try again."));
    }, 180000);
    voicePending.set(id, { ok, bad, timer });
    voiceWorker.postMessage({ id, type, text });
  });
}
function prepareVoice() {
  if (voiceState === "ready") return Promise.resolve();
  if (voiceLoad) return voiceLoad;
  voiceState = "loading";
  status();
  voiceLoad = fromVoice("prepare")
    .then(
      () => {
        voiceState = "ready";
      },
      () => {
        voiceState = "failed";
        throw Error("Could not load Meta voice. Your written reply is still available.");
      },
    )
    .finally(() => {
      voiceLoad = null;
      status();
    });
  return voiceLoad;
}
el("prepare").onclick = async () => {
  say("Downloading Meta’s voice. You can keep using text.");
  try {
    await prepareVoice();
    say("Meta voice ready.");
  } catch (e) {
    say(e.message);
  }
};
function attach(blob, note) {
  pending = blob;
  if (recordUrl) URL.revokeObjectURL(recordUrl);
  recordUrl = URL.createObjectURL(blob);
  el("recording").src = recordUrl;
  el("recording").hidden = false;
  el("micStatus").textContent = note;
  el("transcribe").disabled = busy || !serviceReady;
  next("Click Transcribe with Azure when you’re ready to send the recording.");
}
el("fileBtn").onclick = () => el("file").click();
el("file").onchange = () => {
  const f = el("file").files[0];
  if (!f) return;
  if (f.size > 6000000) return say("Choose a smaller WAV recording.");
  attach(f, "WAV selected. Nothing sent.");
};
el("rec").onclick = async () => {
  if (recorder?.state === "recording") {
    recorder.stop();
    return;
  }
  if (el("rec").disabled) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
    return micNote("Mic recording is unavailable here. Open this page in Edge or Chrome, or choose a WAV file.");
  el("rec").disabled = true;
  micNote("Waiting for microphone access… Look for Allow near the address bar.");
  let timeout,
    expired = false;
  try {
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((x) => MediaRecorder.isTypeSupported(x));
    const requested = navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1 }, video: false })
      .then((stream) => {
        if (expired) {
          for (const track of stream.getTracks()) track.stop();
          throw Error("MicTimeout");
        }
        return stream;
      });
    media = await Promise.race([
      requested,
      new Promise((_, reject) => {
        timeout = setTimeout(() => {
          expired = true;
          reject(Error("MicTimeout"));
        }, 15000);
      }),
    ]);
    recorder = new MediaRecorder(media, mime ? { mimeType: mime } : {});
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onstop = async () => {
      clearTimeout(timer);
      for (const track of media.getTracks()) track.stop();
      media = null;
      el("rec").textContent = "Record Fijian";
      el("rec").classList.remove("recording");
      try {
        attach(
          await wav(new Blob(chunks, { type: recorder.mimeType })),
          "Recording ready. Listen, then choose whether to send it.",
        );
      } catch {
        micNote("Could not prepare that recording. Try a WAV file.");
      }
    };
    recorder.start();
    el("rec").textContent = "Stop recording";
    el("rec").classList.add("recording");
    el("micStatus").textContent = "Recording locally…";
    timer = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, 45000);
  } catch (e) {
    if (media) {
      for (const track of media.getTracks()) track.stop();
    }
    media = null;
    micNote(
      expired
        ? "No mic response yet. Check the permission prompt or use the Mila clip."
        : e.name === "NotFoundError" || e.name === "NotReadableError"
          ? "No usable mic found. Check your computer’s microphone or use the Mila clip."
          : "Microphone access unavailable. Allow it in your browser settings or use the Mila clip.",
    );
  } finally {
    clearTimeout(timeout);
    el("rec").disabled = false;
  }
};
async function wav(blob) {
  const ctx = new AudioContext();
  let buf;
  try {
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } finally {
    await ctx.close();
  }
  const sr = 16000,
    n = Math.max(1, Math.round(Math.min(45, buf.duration) * sr)),
    offline = new OfflineAudioContext(1, n, sr);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start();
  const samples = (await offline.startRendering()).getChannelData(0);
  const bytes = new ArrayBuffer(44 + n * 2),
    v = new DataView(bytes);
  const ascii = (p, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + 2 * i, x < 0 ? x * 32768 : x * 32767, true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}
el("transcribe").onclick = async () => {
  if (!pending || busy) return;
  busyOn(true);
  micNote("Azure is transcribing…");
  try {
    el("transcript").value = (await call("/transcribe", pending, "audio/wav")).text;
    micNote("Transcript ready below.");
    next("Check what Azure heard. Fix any words it missed, then send.");
    el("transcript").focus();
    say("Check the words, then send when you’re ready.");
  } catch (e) {
    micNote(e.message);
  } finally {
    busyOn(false);
  }
};
el("beach").onclick = () => {
  el("transcript").value = beach;
  el("transcript").focus();
  next("Click Send to Language Buddy to try the sample.");
  say("Your example is ready to send.");
};
async function playLatest(reply = current, automatic = false) {
  if (!reply || playingReply) return;
  playingReply = true;
  el("replay").disabled = true;
  try {
    if (voiceState !== "ready") {
      say("Reply is on screen. Loading the Meta voice…");
      await prepareVoice();
    }
    if (current !== reply || (automatic && !el("auto").checked)) return;
    if (voiced !== reply) {
      const b = new Blob([await fromVoice("speak", reply)], { type: "audio/wav" });
      if (playUrl) URL.revokeObjectURL(playUrl);
      if (current !== reply || (automatic && !el("auto").checked)) return;
      playUrl = URL.createObjectURL(b);
      voiced = reply;
    }
    el("player").src = playUrl;
    el("player").hidden = false;
    try {
      await el("player").play();
      say("Playing the Buddy’s reply.");
    } catch {
      say("Tap Play on the audio player to hear the reply.");
    }
  } finally {
    playingReply = false;
    el("replay").disabled = busy || !current;
    if (current && current !== reply && el("auto").checked) playLatest(current, true).catch((e) => say(e.message));
  }
}
el("send").onclick = async () => {
  const t = el("transcript").value.trim();
  if (!t || busy) return say("Add or review your Fijian text first.");
  busyOn(true);
  el("player").pause();
  say("Writing one Fijian follow-up…");
  try {
    const r = await call("/reply", { text: t, history });
    bubble("user", t);
    bubble("assistant", r.text);
    history.push({ role: "user", text: t }, { role: "assistant", text: r.text });
    history = history.slice(-6);
    current = r.text;
    el("transcript").value = "";
    say("Reply ready.");
    next("Keep talking: record or type your next answer.");
    if (el("auto").checked) playLatest(r.text, true).catch((e) => say(e.message));
  } catch (e) {
    say(e.message);
  } finally {
    busyOn(false);
  }
};
el("replay").onclick = async () => {
  try {
    await playLatest();
  } catch (e) {
    say(e.message);
  }
};
el("reset").onclick = () => {
  history = [];
  current = "";
  voiced = "";
  el("player").pause();
  el("player").hidden = true;
  el("chat").replaceChildren();
  el("transcript").value = "";
  el("replay").disabled = true;
  say("New conversation.");
};
window.addEventListener("pagehide", () => {
  if (media) {
    for (const track of media.getTracks()) track.stop();
  }
  if (voiceWorker) voiceWorker.terminate();
  voiceWorker = null;
  voiceState = "not ready";
});
busyOn(false);
status().catch((e) => say(e.message));
setInterval(() => status().catch(() => {}), 2500);
