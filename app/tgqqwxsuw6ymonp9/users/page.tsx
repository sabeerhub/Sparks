/**
 * app/tgqqwxsuw6ymonp9/users/page.tsx — Users (Phase 2).
 * ─────────────────────────────────────────────────────────────────────────
 * Search users by name or username, filter by account status, page
 * through results (50 per page). Email search is a separate exact
 * match: it returns at most one user, and every email search is
 * written to the audit log server-side. Each row links to the user
 * detail page. No date of birth, no email, and no message content is
 * shown here.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AdminTable } from "@/components/control/AdminTable";
import { FilterBar } from "@/components/control/FilterBar";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  listAdminUsers,
  searchAdminUserByEmail,
  type AdminUserDetail,
  type AdminUserRow,
} from "@/services/admin-users-service";

type StatusFilter = "all" | "active" | "suspended" | "banned";

function formatDate(iso: string | null): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function ControlUsersPage() {
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [emailQuery, setEmailQuery] = useState("");
  const [emailResult, setEmailResult] = useState<AdminUserDetail | "not-found" | null>(null);
  const [emailLoading, setEmailLoading] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);

  const loadFirstPage = useCallback(async (q: string, s: StatusFilter) => {
    setLoading(true);
    setError(null);
    try {
      const page = await listAdminUsers({ query: q, status: s, limit: 50 });
      setUsers(page.users);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load users. Please try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFirstPage(submittedQuery, status);
  }, [loadFirstPage, submittedQuery, status]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await listAdminUsers({
        query: submittedQuery,
        status,
        cursor: nextCursor,
        limit: 50,
      });
      setUsers((current) => [...current, ...page.users]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load more users. Please try again.");
    } finally {
      setLoadingMore(false);
    }
  };

  const runEmailSearch = async () => {
    const email = emailQuery.trim();
    if (!email) {
      setEmailError("Enter an email address.");
      return;
    }
    setEmailLoading(true);
    setEmailError(null);
    setEmailResult(null);
    try {
      const found = await searchAdminUserByEmail(email);
      setEmailResult(found ?? "not-found");
    } catch (err) {
      setEmailError(err instanceof Error ? err.message : "Couldn't search by email. Please try again.");
    } finally {
      setEmailLoading(false);
    }
  };

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
        Users
      </h2>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Search by name or username, or find one user by exact email match.
      </p>

      <form
        className="mt-6"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmittedQuery(query.trim());
        }}
      >
        <FilterBar>
          <div className="w-full sm:flex-1 sm:min-w-[200px]">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name or username"
              aria-label="Search name or username"
            />
          </div>
          <select
            value={status}
            onChange={(event) => setStatus(event.target.value as StatusFilter)}
            className="glass-input px-4 py-4 rounded-full outline-none text-body w-full sm:w-auto"
            style={{ color: "var(--color-black)" }}
            aria-label="Filter by account status"
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="banned">Banned</option>
          </select>
          <Button type="submit" size="md">
            Search
          </Button>
        </FilterBar>
      </form>

      <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
        <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
          Search by email
        </h3>
        <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
          Exact match only — never a partial match. Every email search is written to
          the audit log.
        </p>
        <div className="mt-3">
          <FilterBar>
            <div className="w-full sm:flex-1 sm:min-w-[200px]">
              <Input
                value={emailQuery}
                onChange={(event) => setEmailQuery(event.target.value)}
                placeholder="user@example.com"
                aria-label="Search by email"
                type="email"
              />
            </div>
            <Button size="md" onClick={runEmailSearch} loading={emailLoading}>
              Search by email
            </Button>
          </FilterBar>
        </div>
        {emailError ? (
          <p className="text-body mt-3" style={{ color: "var(--color-red)" }}>
            {emailError}
          </p>
        ) : null}
        {emailResult === "not-found" ? (
          <p className="text-body mt-3" style={{ color: "var(--color-gray-1)" }}>
            No user has that email.
          </p>
        ) : emailResult ? (
          <div className="mt-3">
            <AdminTable
              columns={["User", "Joined", "Status"]}
              rows={[
                [
                  <Link
                    key="name"
                    href={`/tgqqwxsuw6ymonp9/users/${emailResult.id}`}
                    className="font-semibold"
                    style={{ color: "var(--color-blue)" }}
                  >
                    {emailResult.full_name} (@{emailResult.username})
                  </Link>,
                  formatDate(emailResult.created_at),
                  emailResult.account_status,
                ],
              ]}
            />
          </div>
        ) : null}
      </div>

      {loading ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4" aria-label="Loading users">
          <div className="space-y-3 animate-pulse" aria-hidden="true">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-full flex-shrink-0" style={{ background: "var(--color-gray-3)" }} />
                <div className="flex-1 space-y-2">
                  <div className="h-3 rounded-full w-1/2" style={{ background: "var(--color-gray-3)" }} />
                  <div className="h-3 rounded-full w-1/3" style={{ background: "var(--color-gray-3)" }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : error ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
          <p className="text-body font-medium" style={{ color: "var(--color-red)" }}>
            {error}
          </p>
          <div className="mt-4">
            <Button
              variant="secondary"
              size="md"
              onClick={() => loadFirstPage(submittedQuery, status)}
            >
              Try again
            </Button>
          </div>
        </div>
      ) : (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
          <AdminTable
            columns={["User", "Joined", "Status", "Badges", "Last active", "Spark points"]}
            rows={users.map((user) => [
              <Link
                key="name"
                href={`/tgqqwxsuw6ymonp9/users/${user.id}`}
                className="font-semibold"
                style={{ color: "var(--color-blue)" }}
              >
                {user.full_name} (@{user.username})
              </Link>,
              formatDate(user.created_at),
              user.account_status,
              user.badges.length > 0 ? user.badges.join(", ") : "—",
              formatDate(user.last_activity),
              // Migration 0050 — real total; null reads as Unavailable.
              user.spark_points === null
                ? "Unavailable"
                : user.spark_points.toLocaleString(),
            ])}
            emptyText="No users match this search."
          />
          {nextCursor ? (
            <div className="mt-4">
              <Button variant="secondary" size="md" onClick={loadMore} loading={loadingMore}>
                Load more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
