import { useEffect, useRef, useState } from "react";
import { FiMic, FiSquare } from "react-icons/fi";
import { apiFetch, reportError } from "../lib/api";
import { listen, type ListenStatus } from "../lib/speech";
import type { Notice } from "../types";

export type AssistantResult<F> = { fields: F; remove_medicines: string[]; clear: string[]; warnings: string[]; allergies?: string };

const STATUS: Record<ListenStatus, string> = {
  starting: "Starting the microphone... wait a moment. If the browser asks, press Allow.",
  listening: "Listening - speak now.",
  hearing: "Hearing you... press stop when done.",
  silent: "No speech is coming through. Speak closer, or check which microphone the browser is using and that it is not muted.",
};

type Props<F> = {
  patientId: string;
  /** The prescription as it stands, so the assistant can change or remove what is already there. */
  getCurrent: () => Record<string, unknown>;
  apply: (result: AssistantResult<F>) => { changes: string[]; undo: () => void };
  setNotice: (notice: Notice) => void;
};

/** Speak or type an instruction; the server's AI turns it into changes on the open prescription. Nothing is saved.
 *  Give it a key per patient so a recording can never change another patient's prescription. */
export default function VoiceAssistant<F>({ patientId, getCurrent, apply, setNotice }: Props<F>) {
  const [listening, setListening] = useState(false);
  const [working, setWorking] = useState(false);
  const [text, setText] = useState("");
  const [done, setDone] = useState<{ changes: string[]; warnings: string[]; allergies: string; undo: (() => void) | null } | null>(null);
  const [status, setStatus] = useState<ListenStatus>("starting");
  const session = useRef<ReturnType<typeof listen> | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  const latest = useRef({ getCurrent, apply });
  latest.current = { getCurrent, apply };

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      session.current?.abort();
    };
  }, []);

  const run = async (instruction: string) => {
    if (!instruction) {
      setNotice({ type: "warning", message: "Nothing was heard. Check the microphone and try again, or type the instruction." });
      return;
    }
    setWorking(true);
    setDone(null);
    try {
      const data = await apiFetch<AssistantResult<F>>("/api/voice/assistant", {
        method: "POST",
        body: JSON.stringify({ transcript: instruction, patient_id: patientId, current: latest.current.getCurrent() }),
      });
      if (!alive.current) return;
      const { changes, undo } = latest.current.apply(data);
      setDone({ changes, warnings: data.warnings, allergies: data.allergies || "", undo: changes.length ? undo : null });
      if (changes.length) setText("");
    } catch (error) {
      if (alive.current) reportError(setNotice, error as { message?: string; status?: number }, "The voice assistant could not process that.");
    } finally {
      if (alive.current) setWorking(false);
    }
  };

  // Keep the newest words in view while dictating.
  useEffect(() => {
    if (listening && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [listening, text]);

  const Recognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  const micProblem = !window.isSecureContext
    ? "The microphone does not work on this address. Open the app with https:// (or http://localhost), or type the instruction."
    : !Recognition
      ? "Voice input is not supported in this browser. Use Chrome or Edge, or type the instruction."
      : "";

  const start = () => {
    if (micProblem) {
      setNotice({ type: "warning", message: micProblem });
      return;
    }
    setDone(null);
    setListening(true);
    try {
      session.current = listen(Recognition, text, {
        onText: setText,
        onStatus: setStatus,
        onError: (message) => setNotice({ type: "error", message }),
        onDone: (heard) => {
          setListening(false);
          setText(heard);
          void run(heard);
        },
      });
    } catch {
      setListening(false);
      setNotice({ type: "error", message: "The microphone could not be started. Reload the page and try again." });
    }
  };

  const stop = () => session.current?.stop();

  return (
    <div className="doctor-rx-card" style={{ marginBottom: 16 }}>
      <h3 className="doctor-rx-card-title" style={{ marginBottom: 4 }}>AI Voice Assistant</h3>
      <p className="muted" style={{ margin: "0 0 10px", fontSize: 12.5 }}>
        Speak or type, for example: "Fever and cough, viral fever, paracetamol 650 twice a day for 3 days, review after 5 days" or "remove paracetamol".
      </p>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
        <button type="button" onClick={listening ? stop : start} disabled={working} aria-pressed={listening}
          aria-label={listening ? "Stop listening" : "Start listening"} title={listening ? "Stop and fill the prescription" : "Start listening"}
          style={{ width: 44, height: 44, flex: "none", display: "grid", placeItems: "center", borderRadius: "50%", border: "none", cursor: working ? "default" : "pointer",
            background: listening ? "#b91c1c" : "#1B3B5A", color: "#fff", opacity: working ? 0.6 : 1 }}>
          {listening ? <FiSquare size={18} /> : <FiMic size={20} />}
        </button>
        <textarea ref={box} className="doctor-rx-textarea" rows={3} maxLength={5000} value={text} readOnly={listening} aria-label="Assistant instruction"
          onChange={(e) => setText(e.target.value)} style={{ flex: 1, minWidth: 180 }}
          placeholder={listening ? STATUS[status] : "Press the mic and speak, or type here"} />
        <button type="button" className="doctor-rx-queue-btn doctor-rx-queue-btn--primary" style={{ padding: "8px 14px", fontSize: 12.5 }}
          onClick={() => void run(text.trim())} disabled={listening || working || !text.trim()}>
          {working ? "Working..." : "Apply"}
        </button>
      </div>
      {listening && (
        <div role="status" style={{ marginTop: 8, fontSize: 12.5, fontWeight: 600, color: status === "silent" ? "#b45309" : "#1B3B5A" }}>{STATUS[status]}</div>
      )}
      {!listening && micProblem && <div style={{ marginTop: 8, fontSize: 12.5, fontWeight: 600, color: "#b45309" }}>{micProblem}</div>}
      {done && (
        <div role="status" style={{ marginTop: 10, fontSize: 12.5 }}>
          {done.allergies && <div style={{ color: "#b45309", fontWeight: 600 }}>Recorded allergies: {done.allergies}</div>}
          {done.warnings.map((w) => <div key={w} style={{ color: "#b91c1c", fontWeight: 600 }}>Warning: {w}</div>)}
          {done.changes.length === 0 ? <div className="muted">Nothing to change was recognised.</div> : (
            <>
              <ul style={{ margin: "6px 0", paddingLeft: 18 }}>{done.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <span className="muted">Please check before saving the prescription.</span>
                {done.undo && (
                  <button type="button" className="doctor-rx-queue-btn" style={{ padding: "4px 10px", fontSize: 12 }}
                    onClick={() => { done.undo?.(); setDone(null); setNotice({ type: "info", message: "Assistant changes undone." }); }}>
                    Undo
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
