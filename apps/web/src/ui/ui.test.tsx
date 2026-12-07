import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../fetch-json.ts";
import { formatTime, formatUtcTime, hostTimeZone, setHostTimeZone } from "./format-time.ts";
import { NewBadge } from "./new-badge.tsx";
import { NoticeAlert } from "./notice-alert.tsx";
import { PageError } from "./page-error.tsx";
import { PageLoading } from "./page-loading.tsx";

describe("PageLoading", () => {
  it("says what is loading", () => {
    render(<PageLoading label="Loading disks…" />);
    expect(screen.getByRole("status").textContent).toBe("Loading disks…");
  });
});

describe("PageError", () => {
  it("says what failed and why, and tries again", () => {
    const onRetry = vi.fn<() => void>();
    render(
      <PageError
        title="Couldn't load disks"
        error={new ApiError(500, { code: "internal", message: "The database is busy." })}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("alert").textContent).toContain("Couldn't load disks");
    expect(screen.getByText("The database is busy.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("says when the server doesn't answer", () => {
    render(<PageError title="Couldn't load disks" error={new TypeError("Failed to fetch")} onRetry={() => undefined} />);
    expect(screen.getByText("The server is not answering.")).toBeTruthy();
  });
});

describe("formatTime", () => {
  it("is an em dash for a missing value", () => {
    expect(formatTime(null)).toBe("—");
    expect(formatTime(undefined)).toBe("—");
    expect(formatUtcTime(null)).toBe("—");
  });

  it("formats in UTC whatever the host zone is", () => {
    expect(formatUtcTime("2026-12-07T14:05:09Z")).toBe("7 Dec 2026, 14:05:09");
  });

  it("formats in the host's time zone", () => {
    const expected = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
      Date.parse("2026-12-07T14:05:09Z"),
    );
    expect(formatTime("2026-12-07T14:05:09Z")).toBe(expected);
  });

  it("formats in the zone the host reports once it is set, and in the browser's again after a reset", () => {
    const browser = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(
      Date.parse("2026-12-07T14:05:09Z"),
    );
    try {
      setHostTimeZone("Asia/Tokyo");
      expect(hostTimeZone()).toBe("Asia/Tokyo");
      // 14:05 UTC is 23:05 in Tokyo (UTC+9).
      expect(formatTime("2026-12-07T14:05:09Z")).toBe("7 Dec 2026, 23:05");
      // The audit log stays in UTC.
      expect(formatUtcTime("2026-12-07T14:05:09Z")).toBe("7 Dec 2026, 14:05:09");
    } finally {
      setHostTimeZone(null);
    }
    expect(formatTime("2026-12-07T14:05:09Z")).toBe(browser);
  });

  it("keeps the browser's zone when the host's is unknown", () => {
    const browser = hostTimeZone();
    try {
      setHostTimeZone("Not/AZone");
      expect(hostTimeZone()).toBe(browser);
    } finally {
      setHostTimeZone(null);
    }
  });
});

describe("NoticeAlert", () => {
  it("is an error for a failed run, with Mark seen and Run again", () => {
    const onMarkSeen = vi.fn<() => void>();
    const onRunAgain = vi.fn<() => void>();
    render(
      <NoticeAlert kind="failed" title="Photos failed" onMarkSeen={onMarkSeen} onRunAgain={onRunAgain}>
        The disk was unplugged.
      </NoticeAlert>,
    );

    expect(screen.getByRole("alert").textContent).toContain("Photos failed");
    fireEvent.click(screen.getByRole("button", { name: "Mark seen" }));
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    expect(onMarkSeen).toHaveBeenCalledTimes(1);
    expect(onRunAgain).toHaveBeenCalledTimes(1);
  });

  it("is a warning for a skipped run, without Run again when it can't be offered", () => {
    render(<NoticeAlert kind="skipped" title="Photos skipped" onMarkSeen={() => undefined} />);

    expect(screen.getByRole("status").textContent).toContain("Photos skipped");
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });
});

describe("NewBadge", () => {
  it("says New", () => {
    render(<NewBadge />);
    expect(screen.getByText("New")).toBeTruthy();
  });
});
