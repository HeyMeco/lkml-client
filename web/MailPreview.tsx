import { useState } from "react";
import type { PreviewMail } from "../shared/types.ts";
import { MessageBody } from "./MessageBody.tsx";

/** The mails as readers see them, or the exact text that goes out. */
export function MailPreview({ mails, onRef }: { mails: PreviewMail[]; onRef: (ref: string) => void }) {
  const [plain, setPlain] = useState(false);
  return (
    <div className="preview">
      <div className="row">
        <div className="tabs" role="tablist" aria-label="Preview format">
          <button role="tab" aria-selected={!plain} onClick={() => setPlain(false)}>Formatted</button>
          <button role="tab" aria-selected={plain} onClick={() => setPlain(true)}>Text</button>
        </div>
        {plain && <span className="muted">Exactly what will be sent</span>}
      </div>
      <div className="mails">
        {mails.map((m, i) =>
          plain ? (
            <pre className="raw" key={i}>{m.raw}</pre>
          ) : (
            <article className="mail" key={i}>
              <h3>{m.subject}</h3>
              <dl>
                <dt>From</dt><dd>{m.from}</dd>
                {m.to && <><dt>To</dt><dd>{m.to}</dd></>}
                {m.cc && <><dt>Cc</dt><dd>{m.cc}</dd></>}
              </dl>
              <MessageBody id="" body={m.body} split={false} bars onRef={onRef} />
            </article>
          ),
        )}
      </div>
    </div>
  );
}
