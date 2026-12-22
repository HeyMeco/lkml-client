import SMTPConnection from "nodemailer/lib/smtp-connection";
import type { ServerConfig } from "../shared/types.ts";
import { buildMessage, type Outgoing } from "./build.ts";

export class Smtp {
  #conn: InstanceType<typeof SMTPConnection>;
  #fail: ((e: Error) => void) | null = null;
  #dead: Error | null = null;
  eightBit = false;

  private constructor(cfg: ServerConfig) {
    this.#conn = new SMTPConnection({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.security === "tls",
      requireTLS: cfg.security === "starttls",
      ignoreTLS: cfg.security === "none",
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000,
    });
    this.#conn.on("error", (e: Error) => {
      this.#dead = e;
      this.#fail?.(e);
    });
    this.#conn.on("end", () => {
      this.#dead ??= new Error("The mail server closed the connection");
      this.#fail?.(this.#dead);
    });
  }

  #step<T>(run: (done: (e: Error | null | undefined, v?: T) => void) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.#dead) return reject(this.#dead);
      this.#fail = reject;
      run((e, v) => {
        this.#fail = null;
        if (e) reject(e);
        else resolve(v as T);
      });
    });
  }

  static async open(cfg: ServerConfig, pass: string | null): Promise<Smtp> {
    const s = new Smtp(cfg);
    try {
      await s.#step<void>((done) => s.#conn.connect((e) => done(e)));
      s.eightBit = (s.#conn as unknown as { _supportedExtensions: string[] })._supportedExtensions.includes("8BITMIME");
      if (cfg.user) await s.#step<boolean>((done) => s.#conn.login({ credentials: { user: cfg.user, pass: pass ?? "" } }, done));
      return s;
    } catch (e) {
      s.#conn.close();
      throw e;
    }
  }

  /** Resolves with the addresses the server refused; rejects if nothing was accepted. */
  async send(m: Outgoing, rcpt: string[]): Promise<{ raw: Buffer; rejected: string[] }> {
    const raw = buildMessage(m, this.eightBit);
    const info = await this.#step<{ rejected: string[] }>((done) =>
      this.#conn.send({ from: m.from.address, to: rcpt, use8BitMime: this.eightBit && raw.some((b) => b > 127), size: raw.length }, raw, done),
    );
    return { raw, rejected: info.rejected };
  }

  close(): void {
    this.#fail = null;
    this.#conn.quit();
  }
}
