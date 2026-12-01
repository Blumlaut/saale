"use client";

import { useState } from "react";
import { Page } from "@/components/layout/page";
import { Inbox } from "@/components/mail/inbox";
import { AccountSheet } from "@/components/mail/account-sheet";

export default function MailPage() {
  const [showAddAccount, setShowAddAccount] = useState(false);

  return (
    <Page className="gap-0">
      <div className="min-h-0 flex-1 overflow-hidden">
        <Inbox onAddAccount={() => setShowAddAccount(true)} />
      </div>

      <AccountSheet
        open={showAddAccount}
        onOpenChange={setShowAddAccount}
        onSuccess={() => {
          window.dispatchEvent(new CustomEvent("mail:refresh"));
        }}
      />
    </Page>
  );
}
