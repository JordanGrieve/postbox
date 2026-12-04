// next/link outside Next: a plain anchor, which is what it renders anyway.
import type { AnchorHTMLAttributes } from "react";

export default function Link({
  prefetch,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean; href: string }) {
  void prefetch;
  return <a {...rest} />;
}
