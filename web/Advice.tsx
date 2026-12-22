import type { Issue } from "../shared/lint.ts";

const LABEL = { error: "Must fix", warn: "Warning", tip: "Tip" };
const FIX = { trim: "Trim quotes", wrap: "Wrap text", restore: "Add back" };

/** Problems and advice, most serious first. Each one opens to say why it matters. */
export function Advice({ issues, onFix, onShow }: { issues: Issue[]; onFix?: (fix: NonNullable<Issue["fix"]>) => void; onShow?: (messageId: string) => void }) {
  if (!issues.length) return null;
  return (
    <ul className="advice">
      {issues.map((i) => {
        const { fix, messageId } = i;
        const line = <><b className={i.level}>{LABEL[i.level]}</b> <span>{i.text}</span></>;
        return (
          <li key={i.text}>
            {i.why ? (
              <details>
                <summary>{line}</summary>
                <p>{i.why} {i.link && <a href={i.link} target="_blank" rel="noreferrer">Kernel docs</a>}</p>
              </details>
            ) : <div className="plain">{line}</div>}
            {fix && onFix && <button onClick={() => onFix(fix)}>{FIX[fix]}</button>}
            {messageId && onShow && <button onClick={() => onShow(messageId)}>Show</button>}
          </li>
        );
      })}
    </ul>
  );
}

/** Reminds at the last step, without standing in the way. */
export function openWarnings(issues: Issue[]): string {
  const n = issues.filter((i) => i.level === "warn").length;
  return n ? ` ${n} warning${n > 1 ? "s" : ""} not addressed.` : "";
}
