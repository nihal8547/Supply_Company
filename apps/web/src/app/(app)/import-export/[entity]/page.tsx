'use client';
import { useParams } from 'next/navigation';
import { ImportPage, isEntity } from '@/components/import';
import { Empty } from '@/components/ui';

export default function Page() {
  const entity = useParams().entity as string;
  return isEntity(entity) ? <ImportPage key={entity} entity={entity} /> : <Empty title="Page not found" />;
}
