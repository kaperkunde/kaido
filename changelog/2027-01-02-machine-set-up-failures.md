- When a workflow on a main branch fails because its machine could not be set up,
  such as with a full disk, the fixer runs the failed jobs again instead of
  looking for a fault in the code. After three tries, or when somebody cancels
  one, Kaido asks you. Jobs that publish or deploy run again only after you press
  a button for that run.
