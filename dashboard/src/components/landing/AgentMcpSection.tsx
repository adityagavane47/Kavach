'use client';

import Link from 'next/link';
import { useState } from 'react';
import { PressButton } from '@/components/Press';

const MCP_ENDPOINT = 'https://kavach-ebon.vercel.app/api/mcp';
const CLAUDE_CODE_CMD = `claude mcp add --transport http kavach-readonly ${MCP_ENDPOINT}`;

export function AgentMcpSection() {
  const [copied, setCopied] = useState(false);

  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(MCP_ENDPOINT);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">Use Kavach from your agent</h2>
      <p className="mt-4">
        Connect any MCP-compatible agent to the read-only Sepolia endpoint to inspect the bound, fleet limits, activity,
        and simulate trades.
      </p>

      <div className="mt-6 flex max-w-3xl flex-wrap items-center gap-3">
        <code className="break-all rounded-ctl border border-steel bg-ink/[0.04] px-3 py-2 text-[15px]">
          {MCP_ENDPOINT}
        </code>
        <PressButton
          type="button"
          onClick={copyEndpoint}
          className="rounded-ctl border border-ink px-4 py-2 text-t17 font-semibold hover:bg-ink/5"
        >
          {copied ? 'Copied' : 'Copy'}
        </PressButton>
      </div>

      <pre className="mt-4 max-w-3xl overflow-x-auto rounded-ctl bg-ink p-4 text-[15px] text-fog">
        <code>{CLAUDE_CODE_CMD}</code>
      </pre>

      <p className="mt-4">
        <Link href="/docs#connect-your-agent" className="underline underline-offset-4">
          Full MCP &amp; Claude Desktop setup in Docs
        </Link>
      </p>
    </section>
  );
}
