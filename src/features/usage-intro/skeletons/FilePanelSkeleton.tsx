import { SkeletonBar } from "./SkeletonBar";

export function FilePanelSkeleton() {
  return (
    <div className="flex flex-1 flex-col gap-3 p-3" aria-hidden>
      <SkeletonBar className="h-4 w-2/3" />
      <SkeletonBar className="h-3 w-full" />
      <SkeletonBar className="h-3 w-5/6" />
      <SkeletonBar className="h-3 w-4/5 ml-4" />
      <SkeletonBar className="h-3 w-3/4 ml-4" />
      <SkeletonBar className="h-3 w-full ml-8" />
      <SkeletonBar className="h-3 w-5/6 ml-8" />
      <SkeletonBar className="h-3 w-4/5" />
    </div>
  );
}
