export function LandingPreview() {
  return (
    <section className="preview-window" aria-label="Sample Verbatim scope comparison">
      <div className="preview-window-bar">
        <div className="preview-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <span className="preview-url mono">agreement · v1-baseline → v2-diff</span>
        <span className="pill pill-confirmed">V1 Confirmed → V2 Draft</span>
      </div>

      <div className="preview-window-body">
        <div className="preview-pane">
          <div className="preview-pane-head">
            <span className="section-label" style={{ margin: 0 }}>
              Client Voice Note
            </span>
            <span className="code-chip">00:15 · Timed</span>
          </div>

          <div className="preview-passages">
            <div className="preview-passage">
              <div className="preview-passage-meta">
                <span className="code-chip">S1</span>
                <span className="mono preview-time">00:00–00:08</span>
              </div>
              <p className="preview-passage-text">
                “Deliver the 5-page website by Jan 12 for ₹25,000, and add WhatsApp notifications.”
              </p>
            </div>

            <div className="preview-passage">
              <div className="preview-passage-meta">
                <span className="code-chip">S2</span>
                <span className="mono preview-time">00:08–00:15</span>
              </div>
              <p className="preview-passage-text">
                “Also what would Razorpay cost later? Keep online payments out of V1 for now.”
              </p>
            </div>
          </div>
        </div>

        <div className="preview-pane">
          <div className="preview-pane-head">
            <span className="section-label" style={{ margin: 0 }}>
              Git-Style Scope Diff
            </span>
            <span className="pill pill-approved">2 changes · 1 outside</span>
          </div>

          <div className="diff-list">
            <div className="diff-card">
              <div className="diff-card-header">
                <div className="row-wrap">
                  <span className="code-chip">R2</span>
                  <span className="pill pill-draft">Modified</span>
                  <span className="code-chip">S1 · 00:03</span>
                </div>
              </div>
              <div className="diff-lines">
                <div className="diff-line diff-line-remove">
                  <span className="diff-gutter" aria-hidden="true">−</span>
                  <span className="diff-content">Deliver 5-page website by Jan 19.</span>
                </div>
                <div className="diff-line diff-line-add">
                  <span className="diff-gutter" aria-hidden="true">+</span>
                  <span className="diff-content">Deliver 5-page website by Jan 12.</span>
                </div>
              </div>
            </div>

            <div className="diff-card">
              <div className="diff-card-header">
                <div className="row-wrap">
                  <span className="code-chip">R4</span>
                  <span className="pill pill-approved">Added</span>
                  <span className="code-chip">S1 · 00:06</span>
                </div>
              </div>
              <div className="diff-lines">
                <div className="diff-line diff-line-add">
                  <span className="diff-gutter" aria-hidden="true">+</span>
                  <span className="diff-content">WhatsApp order notifications included.</span>
                </div>
              </div>
            </div>

            <div className="inset-card preview-outside">
              <div className="row-wrap" style={{ justifyContent: "space-between" }}>
                <span className="section-label" style={{ margin: 0 }}>
                  Others / Outside agreement
                </span>
                <span className="code-chip">S2 · 00:10</span>
              </div>
              <p className="preview-outside-text">
                Razorpay pricing question — held separate from V2 scope.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
