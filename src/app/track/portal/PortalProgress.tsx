import Link from 'next/link';
import type { StageStatus } from '@/lib/hiring';
import { isComplete, isSelectable, stageCardActionLabel } from '@/lib/candidate-portal-state';
import applicationStyles from '../../apply/application.module.css';
import styles from './portal-layout.module.css';

type ProgressStage = { key: string; title: string; order: number; status: StageStatus; isCurrent: boolean; preparing?: boolean };
type ProgressProps = { portalStages: ProgressStage[]; selectedStageOrder?: number };
type TimelineProps = ProgressProps & { readOnly?: boolean };
type HiringProcessProps = TimelineProps & { mobileSelectedStageOrder?: number };

function stageHref(order: number) {
  return `/track/portal?stage=${order}#selected-stage-title`;
}

function HiringTimeline({ portalStages, selectedStageOrder, readOnly }: TimelineProps) {
  return (
    <ol className={applicationStyles.journey} role="list">
      {portalStages.map(({ key, title, order, status, isCurrent, preparing }) => {
        const selected = selectedStageOrder === order;
        const selectable = isSelectable(status);
        const content = <>
          <span className={`${applicationStyles.stageNumber} ${isComplete(status) ? styles.completeNumber : ''}`} aria-hidden="true">{order}</span>
          <span>{title}<small className={styles.timelineStatus}>{preparing ? 'Preparing' : status}{isCurrent && !selected ? ' · Current stage' : ''}</small></span>
        </>;

        return (
          <li key={key} data-status={status} aria-current={selected ? 'step' : undefined}>
            {!readOnly && selectable ? <Link className={styles.timelineItem} href={stageHref(order)}>{content}</Link>
              : <span className={styles.timelineItem} aria-disabled={!selectable ? true : undefined}>{content}</span>}
          </li>
        );
      })}
    </ol>
  );
}

export function PortalHiringProcess({ mobileSelectedStageOrder, ...props }: HiringProcessProps) {
  return (
    <aside className={`${applicationStyles.process} ${styles.hiringProcess}`} aria-label="Hiring process">
      <div className={applicationStyles.desktopProcess}>
        <p className={applicationStyles.processLabel}>The hiring process</p>
        <HiringTimeline {...props} />
      </div>
      <details className={applicationStyles.mobileProcess}>
        <summary>The hiring process · {props.portalStages.length} stages</summary>
        <HiringTimeline {...props} selectedStageOrder={mobileSelectedStageOrder ?? props.selectedStageOrder} />
      </details>
    </aside>
  );
}

export function PortalProgress({ portalStages, selectedStageOrder, progressPercent }: ProgressProps & {
  progressPercent: number;
}) {
  return (
          <aside
            className={`card p-5 sm:p-6 lg:col-start-2 lg:row-span-3 lg:row-start-1 ${styles.progress}`}
            aria-labelledby="portal-progress-title"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-base font-bold uppercase tracking-[0.18em] text-accent">
                  Progress
                </p>
                <h2
                  id="portal-progress-title"
                  className="mt-2 text-xl font-bold tracking-tight text-ink"
                >
                  Application progress
                </h2>
              </div>
              <p className="text-sm font-bold text-slate-700">
                {progressPercent}%
              </p>
            </div>

            <div className="mt-5 space-y-3">
              {portalStages.map((definition) => {
                const selected = selectedStageOrder === definition.order;
                const selectable = isSelectable(definition.status);
                const href = stageHref(definition.order);
                const cardClassName = `flex items-start gap-3 rounded-2xl border p-3 text-left transition ${
                  selected
                    ? "border-brand bg-brand/5 shadow-sm ring-2 ring-brand/20"
                    : selectable
                      ? "border-slate-200 bg-white hover:border-brand/60 hover:bg-slate-50"
                      : "border-slate-100 bg-slate-50 opacity-75"
                }`;
                const content = (
                  <>
                    <div
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        isComplete(definition.status)
                          ? "bg-emerald-600 text-white"
                          : definition.isCurrent
                            ? "bg-brand text-white"
                            : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {definition.order}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold text-ink">
                          {definition.title}
                        </p>
                        {definition.isCurrent ? (
                          <span className="rounded-full bg-brand/10 px-2 py-0.5 text-xs font-bold text-brand">
                            Current
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs font-semibold text-slate-500">
                        {definition.preparing ? 'Preparing' : definition.status}
                      </p>
                      <p
                        className={`mt-2 text-xs font-bold ${selected ? "text-brand" : selectable ? "text-slate-600" : "text-slate-400"}`}
                      >
                        {definition.preparing && !selected ? 'View status' : stageCardActionLabel(definition.status, selected)}
                      </p>
                    </div>
                  </>
                );

                return selectable ? (
                  <Link
                    className={cardClassName}
                    href={href}
                    key={definition.key}
                    aria-current={selected ? "step" : undefined}
                  >
                    {content}
                  </Link>
                ) : (
                  <div
                    className={cardClassName}
                    key={definition.key}
                    aria-disabled="true"
                  >
                    {content}
                  </div>
                );
              })}
            </div>
          </aside>
  );
}
