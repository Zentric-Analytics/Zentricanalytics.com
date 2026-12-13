-- Legacy invitations remain readable. Recruited employees must receive a new, address-bound invitation.
ALTER TABLE "HrAccountInvitation" ADD COLUMN "recipientEmail" TEXT;
