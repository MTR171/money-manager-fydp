import React, { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bot, Send, X, Sparkles, Loader2 } from 'lucide-react';
import { analyticsAPI } from '../api/client';

const QUICK_PROMPTS = [
  'What is my balance?',
  'How much did I spend on Food?',
  'Who owes me money?',
  'Show spending forecast',
  'Add 150 expense coffee',
];

export default function AIChat({ onTransactionCreated, stacked = false }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      text: "Hi! I'm your Money Manager AI Assistant. Ask me about your balance, category spending, loans, or type e.g. 'Add 200 expense burger'.",
    },
  ]);
  const endRef = useRef(null);

  useEffect(() => {
    if (open && endRef.current) {
      endRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open]);

  const sendMessage = async (textOverride) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;
    setMessages((prev) => [...prev, { role: 'user', text }]);
    if (!textOverride) setInput('');
    setSending(true);
    try {
      const res = await analyticsAPI.chat(text);
      const reply = res.data?.reply || 'Sorry, I could not process that request.';
      setMessages((prev) => [...prev, { role: 'assistant', text: reply }]);
      if (res.data?.action_taken === 'transaction_created' && onTransactionCreated) {
        onTransactionCreated();
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: 'Unable to reach AI assistant right now. Check your connection.' },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {/* Floating AI Assistant Toggle Button */}
      <motion.button
        type="button"
        whileHover={{ scale: 1.09 }}
        whileTap={{ scale: 0.93 }}
        onClick={() => setOpen((o) => !o)}
        aria-label="Toggle AI Assistant"
        title="AI Finance Assistant"
        className={`${
          stacked ? 'w-12 h-12' : 'fixed bottom-40 right-6 md:bottom-24 z-40 w-12 h-12'
        } rounded-full bg-gradient-to-br from-amber-500 via-amber-400 to-emerald-500 text-white shadow-[0_0_24px_rgba(245,158,11,0.45)] ring-2 ring-amber-300/70 dark:ring-amber-400/60 flex items-center justify-center transition-shadow`}
      >
        {open ? <X size={20} /> : <Bot size={21} />}
      </motion.button>

      {/* Chat Drawer / Panel */}
      <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 14, scale: 0.95 }}
          transition={{ type: 'spring', stiffness: 360, damping: 28 }}
          className="mm-neon-card mm-neon-cyan fixed bottom-52 right-4 sm:right-6 md:bottom-40 z-50 w-[calc(100vw-2rem)] sm:w-96 max-h-[70vh] flex flex-col bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-emerald-400/50 dark:border-emerald-400/40 overflow-hidden"
        >
          {/* Header */}
          <div className="px-4 py-3 bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="p-1.5 rounded-lg bg-white/15">
                <Sparkles size={16} className="text-amber-300" />
              </div>
              <div>
                <p className="text-sm font-bold leading-tight">FinTech AI Assistant</p>
                <p className="text-[10px] text-emerald-100">Ask queries or add transactions via chat</p>
              </div>
            </div>
            <button onClick={() => setOpen(false)} className="p-1 hover:bg-white/15 rounded-lg">
              <X size={16} />
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 bg-slate-50/70 dark:bg-slate-900/60 min-h-[220px] max-h-[340px]">
            {messages.map((m, idx) => (
              <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed whitespace-pre-line shadow-xs ${
                    m.role === 'user'
                      ? 'bg-emerald-600 text-white rounded-br-sm'
                      : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-100 dark:border-slate-700 rounded-bl-sm'
                  }`}
                >
                  {m.text}
                </div>
              </div>
            ))}
            {sending && (
              <div className="flex justify-start">
                <div className="bg-white dark:bg-slate-800 border border-slate-100 dark:border-slate-700 rounded-2xl px-3 py-2 text-xs text-slate-400 flex items-center gap-1.5">
                  <Loader2 size={13} className="animate-spin text-emerald-500" />
                  Thinking...
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Quick prompts */}
          <div className="px-3 py-2 border-t border-slate-100 dark:border-slate-700 flex gap-1.5 overflow-x-auto bg-white dark:bg-slate-800">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => sendMessage(q)}
                className="text-[11px] whitespace-nowrap px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800 hover:bg-emerald-100 transition-colors"
              >
                {q}
              </button>
            ))}
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage();
            }}
            className="p-2.5 border-t border-slate-100 dark:border-slate-700 bg-white dark:bg-slate-800 flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask balance or 'Add 200 expense lunch'..."
              className="flex-1 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
            <button
              type="submit"
              disabled={!input.trim() || sending}
              className="p-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white transition-colors"
              aria-label="Send message"
            >
              <Send size={15} />
            </button>
          </form>
        </motion.div>
      )}
      </AnimatePresence>
    </>
  );
}
