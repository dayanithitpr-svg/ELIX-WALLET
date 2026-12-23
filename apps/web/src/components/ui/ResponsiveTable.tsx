import React from 'react';

export interface ResponsiveColumn<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  render: (row: T) => React.ReactNode;
  mobileLabel?: string;
}

export function ResponsiveTable<T>({
  rows,
  columns,
  getKey,
  onRowClick,
  renderMobileCard,
}: {
  rows: T[];
  columns: ResponsiveColumn<T>[];
  getKey: (row: T, index: number) => string;
  onRowClick?: (row: T) => void;
  renderMobileCard?: (row: T) => React.ReactNode;
}) {
  return (
    <>
      <div className="responsive-table-desktop table-wrap">
        <table className="table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} style={{ textAlign: col.align ?? 'left' }}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => (
              <tr
                key={getKey(row, idx)}
                className={onRowClick ? 'table-row-clickable' : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((col) => (
                  <td key={col.key} style={{ textAlign: col.align ?? 'left' }}>
                    {col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="responsive-table-mobile">
        {rows.map((row, idx) => (
          <div
            key={getKey(row, idx)}
            className="card-subtle"
            style={{
              cursor: onRowClick ? 'pointer' : 'default',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
          >
            {renderMobileCard
              ? renderMobileCard(row)
              : columns.map((col) => (
                  <div
                    key={col.key}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      fontSize: 13,
                    }}
                  >
                    <span style={{ color: 'var(--text-muted)' }}>
                      {col.mobileLabel ?? col.header}
                    </span>
                    <div style={{ textAlign: 'right' }}>{col.render(row)}</div>
                  </div>
                ))}
          </div>
        ))}
      </div>
    </>
  );
}
