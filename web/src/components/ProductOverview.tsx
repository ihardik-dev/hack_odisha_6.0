import { useState } from "react";
import {
  ArrowRight,
  FileCheck2,
  FileText,
  GitCompare,
  History,
  Link2,
  MessageSquareQuote,
  Mic,
  Share2,
  ShieldAlert,
  type LucideIcon,
} from "lucide-react";

type CapabilityCategory = "all" | "capture" | "diff" | "share";
type WorkflowTarget = "agreement" | "conversation";

interface CapabilityItem {
  id: string;
  category: Exclude<CapabilityCategory, "all">;
  badge: string;
  title: string;
  description: string;
  target: WorkflowTarget;
  actionLabel: string;
  icon: LucideIcon;
}

const CATEGORIES: Array<{ id: CapabilityCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "capture", label: "Voice & Capture" },
  { id: "diff", label: "Diff & Review" },
  { id: "share", label: "Share & Ask AI" },
];

const CAPABILITIES: CapabilityItem[] = [
  {
    id: "voice-summary",
    category: "capture",
    badge: "Voice",
    title: "Voice note transcription & summary",
    description:
      "Upload or record client voice notes in English, Hindi, or Hinglish to extract decisions, open questions, and action items.",
    target: "conversation",
    actionLabel: "Summarise a note",
    icon: Mic,
  },
  {
    id: "three-source-v1",
    category: "capture",
    badge: "V1 Draft",
    title: "Three-source V1 drafting",
    description:
      "Create your V1 baseline from a voice recording, a contract PDF, or typed specifications—all structured into clear clauses.",
    target: "agreement",
    actionLabel: "Start V1 draft",
    icon: FileText,
  },
  {
    id: "source-linking",
    category: "capture",
    badge: "Grounded",
    title: "Clause-to-source linking",
    description:
      "Every extracted term stays linked to its exact passage ID, PDF page number, or playable audio timestamp.",
    target: "agreement",
    actionLabel: "Inspect linking",
    icon: Link2,
  },
  {
    id: "outside-agreement",
    category: "diff",
    badge: "Guardrail",
    title: "Others / Outside agreement",
    description:
      "Tentative ideas, open pricing questions, and ambiguous side remarks are held separately so unagreed chatter never leaks into scope.",
    target: "agreement",
    actionLabel: "Review guardrails",
    icon: ShieldAlert,
  },
  {
    id: "git-diff",
    category: "diff",
    badge: "V2+ Diff",
    title: "Git-style scope comparison",
    description:
      "Compare later recordings, PDFs, or notes against the confirmed baseline with accept, edit, and dismiss controls per change.",
    target: "agreement",
    actionLabel: "Compare changes",
    icon: GitCompare,
  },
  {
    id: "version-history",
    category: "share",
    badge: "History",
    title: "Immutable version timeline",
    description:
      "Preserve every confirmed and client-approved version (V1, V2, V3) alongside revision numbers and approval timestamps.",
    target: "agreement",
    actionLabel: "Open versions",
    icon: History,
  },
  {
    id: "pdf-export",
    category: "share",
    badge: "Export",
    title: "Clearly labeled PDF downloads",
    description:
      "Export versioned PDFs marked clearly as Draft or Client Approved so nobody confuses discussion notes with signed scope.",
    target: "agreement",
    actionLabel: "Create agreement",
    icon: FileCheck2,
  },
  {
    id: "share-approve",
    category: "share",
    badge: "Client",
    title: "Versioned share & one-action approve",
    description:
      "Send clients a scoped share link to inspect clauses and record an explicit formal approval with a single click.",
    target: "agreement",
    actionLabel: "Create agreement",
    icon: Share2,
  },
  {
    id: "ask-ai",
    category: "share",
    badge: "Citations",
    title: "Evidence-backed Ask AI",
    description:
      "Ask questions across conversations or agreements and get answers backed by clickable audio clips, transcript quotes, PDF pages, and approval status.",
    target: "conversation",
    actionLabel: "Try Ask AI",
    icon: MessageSquareQuote,
  },
];

interface ProductOverviewProps {
  onSelectWorkflow: (target: WorkflowTarget) => void;
}

export function ProductOverview({ onSelectWorkflow }: ProductOverviewProps) {
  const [category, setCategory] = useState<CapabilityCategory>("all");

  const visibleCapabilities =
    category === "all"
      ? CAPABILITIES
      : CAPABILITIES.filter((item) => item.category === category);

  return (
    <section className="product-page" aria-labelledby="product-overview-heading">
      <div className="product-header">
        <button
          type="button"
          className="product-eyebrow"
          onClick={() => onSelectWorkflow("agreement")}
        >
          <span>ScopeDiff Platform</span>
          <span aria-hidden="true">·</span>
          <span className="product-eyebrow-link">
            Start drafting V1 <ArrowRight size={14} aria-hidden="true" />
          </span>
        </button>

        <h1 id="product-overview-heading" className="product-title">
          Everything ScopeDiff can do.
        </h1>

        <p className="product-subtitle">
          One workspace for client conversations, Git-style scope comparisons, versioned approvals, and source-verified answers.
        </p>

        <div className="product-toolbar">
          <span className="product-count mono">
            {visibleCapabilities.length}{" "}
            {visibleCapabilities.length === 1 ? "capability" : "capabilities"}
          </span>

          <div className="subtabs" role="tablist" aria-label="Capability categories" style={{ marginBottom: 0 }}>
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                className={`subtab${category === cat.id ? " active" : ""}`}
                onClick={() => setCategory(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="product-grid">
        {visibleCapabilities.map((item) => {
          const Icon = item.icon;
          return (
            <article key={item.id} className="product-card">
              <div className="product-card-top">
                <span className="product-card-icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <span className="pill">{item.badge}</span>
              </div>

              <h2 className="product-card-title">{item.title}</h2>
              <p className="product-card-desc">{item.description}</p>

              <button
                type="button"
                className="product-card-action"
                onClick={() => onSelectWorkflow(item.target)}
              >
                {item.actionLabel}
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            </article>
          );
        })}
      </div>

      <div className="product-cta-strip">
        <button
          type="button"
          className="hero-pill hero-pill-dark"
          onClick={() => onSelectWorkflow("agreement")}
        >
          Create an agreement
        </button>
        <button
          type="button"
          className="hero-pill hero-pill-light"
          onClick={() => onSelectWorkflow("conversation")}
        >
          Summarise a conversation
        </button>
      </div>
    </section>
  );
}
