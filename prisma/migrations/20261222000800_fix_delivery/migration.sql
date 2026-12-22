-- Rules may choose how a fix lands. New columns only, all with a default or null.
ALTER TABLE "Repo" ADD COLUMN "rulesChooseDelivery" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Verdict" ADD COLUMN "delivery" "FixStrategy",
ADD COLUMN "deliveryByRules" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FixRun" ADD COLUMN "deliveryByRules" BOOLEAN NOT NULL DEFAULT false;
