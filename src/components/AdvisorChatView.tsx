import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Check,
  FileEdit,
  Loader2,
  MessageSquare,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { formatMoney } from '../lib/portfolioUtils';
import type {
  AdvisorChatMessage,
  ChatHoldingOperation,
  CurrencyCode,
  Holding,
  InvestorLifeProfile,
} from '../types/portfolio';

interface AdvisorChatViewProps {
  messages: AdvisorChatMessage[];
  holdings: Holding[];
  lifeProfile?: InvestorLifeProfile;
  baseCurrency: CurrencyCode;
  monthlySipDisplay: number;
  isResponding: boolean;
  error: string | null;
  onSendMessage: (content: string) => Promise<void>;
  onApplyProfileUpdate: (
    messageId: string,
    patch: Partial<InvestorLifeProfile>,
  ) => Promise<void>;
  onApplyRecordCorrections: (
    messageId: string,
    operations: ChatHoldingOperation[],
  ) => Promise<void>;
  onClearChat: () => Promise<void>;
}

function describeOperationDiff(
  op: ChatHoldingOperation,
  existing?: Holding,
): string {
  if (op.operation === 'DELETE') {
    return existing
      ? `Remove ${existing.symbol} (${existing.name}) from ledger`
      : op.reason;
  }

  if (op.operation === 'ADD') {
    const qty = op.quantity ?? 1;
    const price = op.currentPrice ?? op.avgCost ?? 0;
    const curr = op.currency || 'INR';
    const owner = op.ownerRelation || 'Self';
    return `Add ${op.symbol || ''} (${op.name || ''}) · ${qty} units @ ${curr} ${price}${
      op.sipAmount ? ` · SIP ${curr} ${op.sipAmount}/mo` : ''
    } · Owner ${owner}`;
  }

  if (!existing) return op.reason;

  const diffs: string[] = [];
  if (op.name !== undefined && op.name !== existing.name) {
    diffs.push(`Name: ${existing.name} -> ${op.name}`);
  }
  if (op.symbol !== undefined && op.symbol !== existing.symbol) {
    diffs.push(`Symbol: ${existing.symbol} -> ${op.symbol}`);
  }
  if (op.quantity !== undefined && op.quantity !== existing.quantity) {
    diffs.push(`Qty: ${existing.quantity} -> ${op.quantity}`);
  }
  if (op.avgCost !== undefined && op.avgCost !== existing.avgCost) {
    diffs.push(`Avg Cost: ${existing.avgCost} -> ${op.avgCost}`);
  }
  if (op.currentPrice !== undefined && op.currentPrice !== existing.currentPrice) {
    diffs.push(`Price: ${existing.currentPrice} -> ${op.currentPrice}`);
  }
  if (op.sipAmount !== undefined && op.sipAmount !== (existing.sipAmount ?? 0)) {
    diffs.push(`SIP: ${existing.sipAmount ?? 0} -> ${op.sipAmount}/mo`);
  }
  if (op.sipDay !== undefined && op.sipDay !== (existing.sipDay ?? 0)) {
    diffs.push(`SIP Day: ${existing.sipDay ?? 0} -> ${op.sipDay}`);
  }
  if (op.couponRate !== undefined && op.couponRate !== existing.couponRate) {
    diffs.push(`Yield: ${existing.couponRate}% -> ${op.couponRate}%`);
  }
  if (op.ownerRelation !== undefined && op.ownerRelation !== (existing.ownerRelation || 'Self')) {
    diffs.push(`Owner: ${existing.ownerRelation || 'Self'} -> ${op.ownerRelation}`);
  }
  if (op.holderName !== undefined && op.holderName !== (existing.holderName || '')) {
    diffs.push(`Holder: ${existing.holderName || 'None'} -> ${op.holderName}`);
  }
  if (op.maturityDate !== undefined && op.maturityDate !== existing.maturityDate) {
    diffs.push(`Maturity: ${existing.maturityDate || 'None'} -> ${op.maturityDate}`);
  }
  if (op.notes !== undefined && op.notes !== existing.notes) {
    diffs.push(`Notes updated`);
  }

  return diffs.length > 0 ? `${existing.symbol}: ${diffs.join(' · ')}` : `${existing.symbol}: ${op.reason}`;
}

export const AdvisorChatView: React.FC<AdvisorChatViewProps> = ({
  messages,
  holdings,
  lifeProfile,
  baseCurrency,
  monthlySipDisplay,
  isResponding,
  error,
  onSendMessage,
  onApplyProfileUpdate,
  onApplyRecordCorrections,
  onClearChat,
}) => {
  const [input, setInput] = useState('');
  const [applyingProfileId, setApplyingProfileId] = useState<string | null>(null);
  const [applyingRecordId, setApplyingRecordId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [promptHint, setPromptHint] = useState<string | null>(null);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isResponding]);

  const holdingsById = useMemo(
    () => new Map(holdings.map((h) => [h.id, h])),
    [holdings],
  );

  const starterPrompts = useMemo(() => {
    const relations = new Set(holdings.map((h) => h.ownerRelation || 'Self'));
    const hasFamilyRelations = Array.from(relations).some((r) => r !== 'Self');

    return [
      'What are the top 3 questions you need from me to tailor my portfolio and SIPs?',
      lifeProfile
        ? 'Review my current life status and tell me which holdings or SIPs should change.'
        : 'I want to share my age, family dependents, loans, and upcoming goals — ask me step by step.',
      'Help me verify and correct any quantities, average buy prices, SIPs, or family owners in my ledger.',
      hasFamilyRelations
        ? 'Analyze investments across Self and family members (Spouse, Son, etc.) for risk and goal alignment.'
        : 'Which single holding in my portfolio looks most overweight or needs rebalancing?',
    ];
  }, [holdings, lifeProfile]);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isResponding) return;
    setInput('');
    setPromptHint(null);
    await onSendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleClickStarter = async (prompt: string) => {
    if (isResponding) return;
    setPromptHint(null);
    await onSendMessage(prompt);
  };

  const handleClickFollowUp = (question: string) => {
    const cleanQ = question.trim();
    if (!cleanQ) return;
    setInput(`Regarding "${cleanQ}": `);
    setPromptHint('Question loaded below — type your answer or press Send.');
    textareaRef.current?.focus();
  };

  const handleApplyProfilePatch = async (
    messageId: string,
    patch: Partial<InvestorLifeProfile>,
  ) => {
    setApplyingProfileId(messageId);
    try {
      await onApplyProfileUpdate(messageId, patch);
    } finally {
      setApplyingProfileId(null);
    }
  };

  const handleApplyRecordOps = async (
    messageId: string,
    ops: ChatHoldingOperation[],
  ) => {
    setApplyingRecordId(messageId);
    try {
      await onApplyRecordCorrections(messageId, ops);
    } finally {
      setApplyingRecordId(null);
    }
  };

  const handleClear = async () => {
    if (clearing || messages.length === 0) return;
    setClearing(true);
    try {
      await onClearChat();
      setPromptHint(null);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Context Header */}
      <section className="bg-white border border-slate-200 rounded-xl px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <MessageSquare className="w-4 h-4 text-teal-700 mt-1 shrink-0" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Gemini Chat LLM
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              {holdings.length} holdings · {formatMoney(monthlySipDisplay, baseCurrency)}/mo SIP ·{' '}
              {lifeProfile
                ? `Age ${lifeProfile.investorAge}, Retire ${lifeProfile.retirementTargetAge}, ${lifeProfile.riskAppetite}`
                : 'Share family inputs or ask to fix holding records in chat'}
            </p>
          </div>
        </div>

        {messages.length > 0 && (
          <button
            type="button"
            disabled={clearing || isResponding}
            onClick={() => void handleClear()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{clearing ? 'Clearing...' : 'Clear Chat'}</span>
          </button>
        )}
      </section>

      {/* Main Conversation Container */}
      <section className="bg-white border border-slate-200 rounded-xl flex flex-col min-h-[540px] max-h-[72vh]">
        {/* Message Viewport */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {messages.length === 0 ? (
            <div className="max-w-2xl mx-auto py-8 space-y-6">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Chat with Gemini LLM about your portfolio, records, or life inputs
                </h3>
                <p className="text-sm text-slate-500 mt-1.5 leading-relaxed">
                  Ask Gemini Chat LLM any question grounded in your holdings and market benchmarks,
                  share family life status updates to save in one click, or tell Gemini to correct
                  quantities, prices, SIPs, or ownership relations directly in your records.
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-medium text-slate-500">
                  Start a conversation
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={isResponding}
                      onClick={() => void handleClickStarter(prompt)}
                      className="text-left px-4 py-3 text-xs leading-relaxed text-slate-700 bg-slate-50 hover:bg-teal-50 hover:text-teal-900 hover:border-teal-200 border border-slate-200 rounded-lg transition-colors cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isUser = msg.role === 'user';
              const isLatestAssistant =
                !isUser &&
                idx ===
                  messages.reduce(
                    (lastIdx, m, i) => (m.role === 'assistant' ? i : lastIdx),
                    -1,
                  );

              if (isUser) {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-2xl bg-slate-900 text-white px-4 py-3 rounded-xl text-sm leading-relaxed whitespace-pre-line">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              const hasProfileAction =
                Boolean(msg.suggestedProfileSummary) &&
                (Boolean(msg.suggestedProfilePatch) || msg.profileApplied);

              const ops = msg.suggestedHoldingOperations ?? [];
              const hasRecordAction =
                (ops.length > 0 && Boolean(msg.suggestedRecordSummary || ops.length > 0)) ||
                Boolean(msg.recordCorrectionsApplied && msg.suggestedRecordSummary);

              return (
                <div key={msg.id} className="flex justify-start">
                  <div className="max-w-3xl w-full space-y-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-700">
                      Gemini Chat LLM
                    </div>

                    <div className="bg-slate-50 px-5 py-4 rounded-xl text-sm leading-relaxed text-slate-800 whitespace-pre-line">
                      {msg.content}
                    </div>

                    {hasRecordAction && (
                      <div className="px-4 py-3 bg-amber-50/70 rounded-lg space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-start gap-2 text-slate-800">
                            <FileEdit className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                            <span>
                              <span className="font-medium text-slate-900">
                                Record corrections:
                              </span>{' '}
                              {msg.suggestedRecordSummary || `${ops.length} ledger update(s)`}
                            </span>
                          </div>

                          {msg.recordCorrectionsApplied ? (
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-700 shrink-0">
                              <Check className="w-3.5 h-3.5" />
                              Applied to Ledger
                            </span>
                          ) : (
                            ops.length > 0 && (
                              <button
                                type="button"
                                disabled={applyingRecordId === msg.id}
                                onClick={() => void handleApplyRecordOps(msg.id, ops)}
                                className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                {applyingRecordId === msg.id
                                  ? 'Applying...'
                                  : `Apply ${ops.length} ${ops.length === 1 ? 'Change' : 'Changes'}`}
                              </button>
                            )
                          )}
                        </div>

                        {!msg.recordCorrectionsApplied && ops.length > 0 && (
                          <ul className="pl-6 space-y-1 font-mono tabular-nums text-[11px] text-slate-600">
                            {ops.map((op, opIdx) => (
                              <li key={opIdx}>
                                {describeOperationDiff(
                                  op,
                                  op.holdingId ? holdingsById.get(op.holdingId) : undefined,
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {hasProfileAction && (
                      <div className="px-4 py-2.5 bg-teal-50/70 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs">
                        <div className="flex items-start gap-2 text-slate-700">
                          <UserCheck className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                          <span>
                            <span className="font-medium text-slate-900">
                              Detected life status update:
                            </span>{' '}
                            {msg.suggestedProfileSummary}
                          </span>
                        </div>

                        {msg.profileApplied ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700 shrink-0">
                            <Check className="w-3.5 h-3.5" />
                            Saved to Life Status
                          </span>
                        ) : (
                          msg.suggestedProfilePatch && (
                            <button
                              type="button"
                              disabled={applyingProfileId === msg.id}
                              onClick={() =>
                                void handleApplyProfilePatch(msg.id, msg.suggestedProfilePatch!)
                              }
                              className="px-3 py-1.5 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {applyingProfileId === msg.id ? 'Saving...' : 'Save to Life Profile'}
                            </button>
                          )
                        )}
                      </div>
                    )}

                    {isLatestAssistant &&
                      msg.followUpQuestions &&
                      msg.followUpQuestions.length > 0 && (
                        <div className="pt-1 space-y-2">
                          <div className="text-[11px] font-medium text-slate-500">
                            Follow-up questions (click to reply or explore)
                          </div>
                          <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                            {msg.followUpQuestions.map((q, qIdx) => (
                              <button
                                key={qIdx}
                                type="button"
                                disabled={isResponding}
                                onClick={() => handleClickFollowUp(q)}
                                className="text-left px-3 py-2 text-xs text-slate-700 bg-white border border-slate-200 hover:border-teal-300 hover:bg-teal-50/50 rounded-lg transition-colors cursor-pointer"
                              >
                                {q}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>
                </div>
              );
            })
          )}

          {isResponding && (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-50 rounded-xl text-xs text-slate-600">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-700" />
                <span>Reviewing your holdings, life status, and market data...</span>
              </div>
            </div>
          )}

          <div ref={threadEndRef} />
        </div>

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-slate-200 p-4 space-y-2.5 bg-white rounded-b-xl"
        >
          {error && (
            <div className="px-3 py-2 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {promptHint && !error && (
            <div className="text-[11px] text-teal-700 px-1">{promptHint}</div>
          )}

          <div className="flex items-end gap-3">
            <textarea
              ref={textareaRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask Gemini Chat LLM about any holding, correct records, or share family life inputs..."
              className="flex-1 resize-none px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-teal-700"
            />
            <button
              type="submit"
              disabled={isResponding || !input.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 h-[42px] text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isResponding ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ArrowUp className="w-4 h-4" />
              )}
              <span>{isResponding ? 'Sending' : 'Send'}</span>
            </button>
          </div>
          <div className="text-[11px] text-slate-400 px-0.5">
            Press Enter to send · Shift + Enter for a new line
          </div>
        </form>
      </section>
    </div>
  );
};
