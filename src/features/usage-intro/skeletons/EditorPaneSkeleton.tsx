import { SkeletonBar } from "./SkeletonBar";

export function EditorPaneSkeleton() {
  return (
    <div className="flex flex-1 flex-col" aria-hidden>
      <div className="flex items-center gap-1 border-b border-line px-2 py-1">
        <SkeletonBar className="h-4 flex-1" />

        <SkeletonBar className="h-4 w-12" />

        <SkeletonBar className="h-4 w-12" />
      </div>

      <div className="flex flex-1 flex-col gap-3 px-4 py-3">
        <SkeletonBar className="h-5 w-2/3" />

        <SkeletonBar className="h-3 w-full" />

        <SkeletonBar className="h-3 w-11/12" />

        <SkeletonBar className="h-3 w-4/5" />

        <SkeletonBar className="h-3 w-full" />
      </div>
    </div>
  );
}
