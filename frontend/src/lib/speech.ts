export type ListenStatus = "starting" | "listening" | "hearing" | "silent";

type Handlers = {
  /** Everything heard so far, including words the browser has not finalised yet. */
  onText: (text: string) => void;
  onStatus: (status: ListenStatus) => void;
  onError: (message: string) => void;
  /** Called once, after listening has ended. */
  onDone: (text: string) => void;
};

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access was blocked. Allow it for this site in the browser and try again.",
  "service-not-allowed": "This browser does not allow speech recognition. Use Chrome or Edge, or type the instruction.",
  "audio-capture": "No microphone was found. Connect one, or choose it in the browser's site settings.",
  network: "The browser's speech service could not be reached. Check the internet connection, use Chrome or Edge, or type the instruction.",
  "language-not-supported": "This browser cannot recognise Indian English. Use Chrome or Edge, or type the instruction.",
};

const join = (...parts: string[]) => parts.map((p) => p.trim()).filter(Boolean).join(" ");

/** Keeps the browser listening until stop(), across the pauses at which it ends a session by itself. */
export function listen(Recognition: any, startText: string, handlers: Handlers, silenceMs = 8000) {
  let committed = startText.trim();
  let session = "";
  let wanted = true;
  let finished = false;
  let emptyRuns = 0;
  let rec: any;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const watchForSilence = () => {
    clearTimeout(timer);
    timer = setTimeout(() => handlers.onStatus("silent"), silenceMs);
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    wanted = false;
    clearTimeout(timer);
    handlers.onDone(join(committed, session));
  };

  const open = () => {
    rec = new Recognition();
    rec.lang = "en-IN";
    rec.continuous = true;
    rec.interimResults = true;
    session = "";
    // Only now is the microphone really capturing; words spoken earlier are lost.
    rec.onaudiostart = () => { handlers.onStatus("listening"); watchForSilence(); };
    rec.onresult = (event: any) => {
      let heard = "";
      for (let i = 0; i < event.results.length; i += 1) heard = join(heard, event.results[i][0].transcript);
      session = heard;
      emptyRuns = 0;
      handlers.onStatus("hearing");
      handlers.onText(join(committed, session));
      watchForSilence();
    };
    rec.onerror = (event: any) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      wanted = false;
      handlers.onError(ERRORS[event.error] || `Voice input stopped (${event.error}).`);
    };
    rec.onend = () => {
      // Keep words that were shown but not yet finalised.
      committed = join(committed, session);
      session = "";
      emptyRuns += 1;
      if (wanted && emptyRuns <= 20) {
        try {
          open();
          return;
        } catch {
          handlers.onError("Voice input stopped. Press the mic to continue.");
        }
      }
      finish();
    };
    rec.start();
  };

  handlers.onStatus("starting");
  open();

  return {
    stop: () => { wanted = false; clearTimeout(timer); rec.stop(); },
    abort: () => {
      wanted = false;
      finished = true;
      clearTimeout(timer);
      rec.abort();
    },
  };
}
