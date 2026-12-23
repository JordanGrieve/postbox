"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

/**
 * The "Features" link in the public nav and its phone menu. Features is a
 * section of the homepage, not a page, so it is marked as where you are while
 * that section crosses the middle of the window (23 Dec 2026). Pricing and
 * Contact are pages, and MarketingNav marks those from `current`.
 *
 * On a page without the section there is nothing to watch, and it stays a
 * plain link.
 */
export default function FeaturesLink({
  className,
  onClick,
}: {
  className: string;
  onClick?: () => void;
}) {
  const [here, setHere] = useState(false);

  useEffect(() => {
    const section = document.getElementById("features");
    if (!section) return;
    // Margins that leave only the window's middle line.
    const observer = new IntersectionObserver(
      (entries) => setHere(entries[entries.length - 1].isIntersecting),
      { rootMargin: "-50% 0px -50% 0px" },
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  return (
    <Link
      prefetch={false}
      className={className}
      href="/#features"
      aria-current={here ? "location" : undefined}
      onClick={onClick}
    >
      Features
    </Link>
  );
}
