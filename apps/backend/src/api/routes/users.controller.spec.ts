import type { User } from '@prisma/client';
import type { AuthenticatedRequest } from '@gitroom/backend/services/auth/auth.middleware';
import { UsersController } from './users.controller';

jest.mock('@gitroom/backend/services/auth/auth.service', () => ({}));
jest.mock('@gitroom/nestjs-libraries/services/exception.filter', () => ({}));
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/subscriptions/subscription.service',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/services/payment/payment.service',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/organizations/organization.service',
  () => ({})
);
jest.mock(
  '@gitroom/nestjs-libraries/database/prisma/users/users.service',
  () => ({})
);
jest.mock('@gitroom/nestjs-libraries/track/track.service', () => ({}));

describe('UsersController organizations', () => {
  const getOrgsByUserId = jest.fn();
  const controller = new UsersController(
    undefined,
    undefined,
    undefined,
    { getOrgsByUserId } as unknown as ConstructorParameters<
      typeof UsersController
    >[3],
    undefined,
    undefined
  );
  const user = { id: 'user' } as User;
  const org = {
    id: 'org',
    name: 'Workspace',
    users: [{ disabled: false, role: 'ADMIN' }],
    subscription: null,
  };
  const storedOrg = { ...org, apiKey: 'private' };

  beforeEach(() => getOrgsByUserId.mockReset());

  it('reuses organizations from authentication and returns the existing fields', async () => {
    const req = {
      userOrganizations: [storedOrg],
    } as unknown as AuthenticatedRequest;
    await expect(controller.getOrgs(user, req)).resolves.toEqual([org]);
    expect(getOrgsByUserId).not.toHaveBeenCalled();
  });

  it('queries memberships when authentication only resolved the impersonated org', async () => {
    getOrgsByUserId.mockResolvedValue([
      storedOrg,
      {
        ...storedOrg,
        id: 'disabled',
        users: [{ disabled: true, role: 'USER' }],
      },
    ]);
    await expect(
      controller.getOrgs(user, {} as AuthenticatedRequest)
    ).resolves.toEqual([org]);
    expect(getOrgsByUserId).toHaveBeenCalledWith(user.id);
  });
});
