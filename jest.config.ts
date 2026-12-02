import type { Config } from 'jest';
import { pathsToModuleNameMapper } from 'ts-jest';
import { readConfigFile, sys } from 'typescript';

const { config } = readConfigFile('tsconfig.base.json', sys.readFile);

export default {
  testEnvironment: 'node',
  moduleNameMapper: pathsToModuleNameMapper(config.compilerOptions.paths, {
    prefix: '<rootDir>/',
  }),
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          module: 'CommonJS',
          esModuleInterop: true,
          experimentalDecorators: true,
          isolatedModules: true,
        },
      },
    ],
  },
} satisfies Config;
