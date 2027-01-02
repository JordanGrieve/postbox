import Image from "next/image";
import { formatBytes, type FileDTO } from "@/lib/attachments";
import { Icon } from "./icons";

/**
 * The files on one message, under its words.
 *
 * Everything opens in its own tab, so the conversation and a half-written reply
 * stay where they are. Our route shows a picture and downloads anything else.
 */
export default function MessageFiles({ files }: { files: FileDTO[] }) {
  if (files.length === 0) return null;
  return (
    // role="list": WebKit drops a list with list-style none from the
    // accessibility tree (ENGINEERING §5).
    <ul className="pbm-files" role="list">
      {files.map((f) => (
        <li key={f.id}>
          <MessageFile file={f} />
        </li>
      ))}
    </ul>
  );
}

function MessageFile({ file }: { file: FileDTO }) {
  if (file.status !== "ready") {
    return (
      <p className="pbm-file pbm-file--gone">
        <Icon name="clip" size={16} />
        <span>
          <b>{file.name}</b>{" "}
          {file.status === "too_large"
            ? "was too big to keep. Ask them to send a smaller one."
            : "couldn’t be saved. Ask them to send it again."}
        </span>
      </p>
    );
  }
  const href = `/api/attachments/${file.id}`;
  if (file.picture) {
    return (
      <a className="pbm-picture" href={href} target="_blank" rel="noreferrer">
        {/* unoptimized: Next's own image route asks for a picture without the
            reader's sign-in, and ours answers nobody else. */}
        <Image
          src={href}
          alt={`Picture ${file.name}, opens in a new tab`}
          width={176}
          height={132}
          loading="lazy"
          unoptimized
        />
      </a>
    );
  }
  return (
    <a className="pbm-file" href={href} target="_blank" rel="noreferrer">
      <Icon name="clip" size={16} />
      <span>
        <b>{file.name}</b>
        {file.byteSize > 0 && <> {formatBytes(file.byteSize)}</>}
        <span className="pbm-sr">,&nbsp;download</span>
      </span>
    </a>
  );
}
