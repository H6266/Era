import type { LucideIcon } from "lucide-react";
import { ArrowRight, Clock3, ShieldCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui/PageHeader";

export type CapabilityItem = {
  title: string;
  description: string;
};

export default function BusinessCapabilityPage({
  eyebrow,
  title,
  description,
  icon: Icon,
  items,
  related,
}: {
  eyebrow: string;
  title: string;
  description: string;
  icon: LucideIcon;
  items: CapabilityItem[];
  related?: Array<{ label: string; to: string }>;
}) {
  return (
    <div className="page-wrap capability-page">
      <PageHeader eyebrow={eyebrow} title={title} description={description} />
      <section className="capability-status" role="status">
        <div className="capability-status-icon"><Icon size={20} /></div>
        <div>
          <span>ERA product module</span>
          <strong>Backend capability not yet operational</strong>
          <p>This workspace is prepared for the domain, but ERA does not expose an authorized live workflow for these actions yet.</p>
        </div>
        <span className="capability-status-badge"><Clock3 size={12} /> Coming online</span>
      </section>

      <section className="capability-grid" aria-label={`${title} capabilities`}>
        {items.map((item) => (
          <article className="capability-card" key={item.title}>
            <div className="capability-card-icon"><Icon size={17} /></div>
            <div>
              <h2>{item.title}</h2>
              <p>{item.description}</p>
            </div>
            <span className="capability-unavailable">Not available</span>
          </article>
        ))}
      </section>

      {related && related.length > 0 && (
        <section className="capability-related">
          <div className="card-heading"><div><h2>Available operational areas</h2><p>Use only connected ERA workflows.</p></div></div>
          <div className="capability-related-links">
            {related.map((item) => (
              <Link key={item.to} to={item.to}>
                <span>{item.label}</span><ArrowRight size={15} />
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="capability-security-note">
        <ShieldCheck size={15} />
        <span>No financial action is simulated on this screen. Live operations require an authorized API, merchant permission, audit trail, and confirmation workflow.</span>
      </div>
    </div>
  );
}
