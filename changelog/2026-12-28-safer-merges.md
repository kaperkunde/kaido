- Merging by itself is stricter. A press of Merge no longer covers a change to
  `.github/**` that came after it. Kaido never merges its own fix with such a
  change, whatever the protected files setting says. A fix whose checks came in
  late starts only when there is room and is tested on the newest code before it
  merges. A batch needs the required checks too: if they run in a workflow of
  their own, it has to run on `kaido-batch/**` as well.
