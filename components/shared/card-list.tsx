import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@kaperkunde/ui/table"
import Link from "next/link"
import type { ReactNode } from "react"

export type CardListColumn<T> = {
  header: string
  cell: (row: T) => ReactNode
}

/**
 * A table from 768 px, one card per row below. The first column is the card's
 * title and, with `href`, the link.
 */
export function CardList<T>({
  rows,
  columns,
  rowKey,
  href,
  empty,
}: {
  rows: T[]
  columns: CardListColumn<T>[]
  rowKey: (row: T) => string
  href?: (row: T) => string
  empty?: ReactNode
}) {
  if (rows.length === 0) return <>{empty ?? null}</>
  const [first, ...rest] = columns
  if (!first) return null
  const title = (row: T) =>
    href ? (
      <Link href={href(row)} className="font-semibold hover:underline">
        {first.cell(row)}
      </Link>
    ) : (
      <span className="font-semibold">{first.cell(row)}</span>
    )

  return (
    <>
      <ul className="flex flex-col gap-2 md:hidden">
        {rows.map((row) => (
          <li
            key={rowKey(row)}
            className="border-border bg-card rounded-card relative border p-4"
          >
            <div className="[&_a]:after:absolute [&_a]:after:inset-0">
              {title(row)}
            </div>
            <dl className="mt-2 flex flex-col gap-1">
              {rest.map((column) => (
                <div key={column.header} className="flex gap-2">
                  {column.header && (
                    <dt className="text-muted-foreground shrink-0">
                      {column.header}
                    </dt>
                  )}
                  <dd className="min-w-0">{column.cell(row)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div className="border-border bg-card rounded-card hidden overflow-hidden border md:block">
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead key={column.header}>{column.header}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={rowKey(row)}>
                <TableCell>{title(row)}</TableCell>
                {rest.map((column) => (
                  <TableCell key={column.header}>{column.cell(row)}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  )
}
