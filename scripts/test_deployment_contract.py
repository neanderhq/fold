"""Keep maintained recipe examples usable without model-generated metadata.

These focused checks catch example drift; the publisher's static validator is
authoritative. Run from any directory with PyYAML 6.0.3 installed.
"""
from pathlib import Path
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1]


class DeploymentExamplesTests(unittest.TestCase):
    def test_installed_foundation_recipe(self):
        metadata = yaml.safe_load((ROOT / '.neander/compose.yaml').read_text())['x-neander']
        self.assertEqual(metadata['migration'], 'nextjs-drizzle')
        self.assertEqual(metadata['ingress']['root_probe'], '/api/health')
        requirements = {item['name']: item for item in metadata['environment']}
        self.assertEqual(metadata['contract_version'], 2)
        self.assertEqual(metadata['managed_services'], {'web': ['auth', 'email']})
        self.assertEqual(requirements.pop('NEANDER_EMAIL_API_URL'), {
            'service': 'web', 'name': 'NEANDER_EMAIL_API_URL', 'required': False, 'source': 'provisioned', 'provider': 'SES',
        })
        self.assertEqual(requirements.pop('NEANDER_AUTH_ACCOUNT_LINK_URL'), {
            'service': 'web', 'name': 'NEANDER_AUTH_ACCOUNT_LINK_URL', 'required': False,
            'source': 'provisioned', 'provider': 'IdentityPlatform',
        })
        for name in ('NEANDER_TEMPLATE_DEMO', 'NEANDER_TEMPLATE_DEMO_FRAME_ANCESTORS'):
            self.assertEqual(requirements.pop(name), {
                'service': 'web', 'name': name, 'required': False, 'source': 'user', 'provider': None,
            })
        self.assertEqual(set(requirements), {'DATABASE_URL', 'FOLD_APP_URL', 'FOLD_APP_SECRET', 'DEMO_PASSWORD'})
        self.assertEqual(requirements['DATABASE_URL']['provider'], 'Neon')
        self.assertEqual(requirements['FOLD_APP_URL']['binding'], 'public_origin')
        self.assertEqual(requirements['FOLD_APP_URL']['provider'], 'Neander')
        for name in ('FOLD_APP_SECRET', 'DEMO_PASSWORD'):
            self.assertIsNone(requirements[name]['provider'])
            self.assertEqual(requirements[name]['source'], 'generated')
            self.assertEqual(requirements[name]['generator'], 'opaque-random')
        for item in requirements.values():
            self.assertEqual(item['service'], 'web')
            self.assertIs(item['required'], True)

    def test_database_and_auth_recipes_declare_complete_requirements(self):
        examples = list((ROOT / '.neander/blocks').glob('*/.neander/compose.yaml.example'))
        self.assertEqual(len(examples), 2)
        for path in examples:
            with self.subTest(block=path.parent.parent.name):
                recipe = yaml.safe_load(path.read_text())
                metadata = recipe['x-neander']
                self.assertIn(metadata['migration'], ('nextjs-drizzle', 'fastapi-alembic'))
                requirements = metadata['environment']
                names = [item['name'] for item in requirements]
                self.assertEqual(len(names), len(set(names)))
                self.assertIn('DATABASE_URL', names)
                for item in requirements:
                    self.assertTrue({'service', 'name', 'required', 'source', 'provider'} <= item.keys())
                    self.assertEqual(item['service'], 'web')
                    self.assertIs(item['required'], True)
                    if item['source'] == 'provisioned':
                        if item['name'] == 'DATABASE_URL':
                            self.assertEqual(item['provider'], 'Neon')
                        else:
                            self.assertEqual(item['provider'], 'Neander')
                            self.assertEqual(item['binding'], 'public_origin')
                    else:
                        self.assertIsNone(item['provider'])
                        self.assertIn(item['source'], ('user', 'generated'))
                        if item['source'] == 'generated':
                            self.assertEqual(item['generator'], 'opaque-random')
                if len(requirements) > 1:
                    self.assertEqual(len(requirements), 5)
                    self.assertEqual(metadata['ingress']['root_probe'], '/api/health')
                    self.assertIn('GOOGLE_CLIENT_ID', names)
                    self.assertIn('GOOGLE_CLIENT_SECRET', names)
                self.assertEqual(recipe['secrets'], {'neander_environment': {'file': '/run/neander/secrets/neander_environment'}})
                self.assertEqual(recipe['services']['web']['secrets'], ['neander_environment'])
                self.assertNotIn('environment', recipe['services']['web'])
                self.assertTrue((ROOT / recipe['services']['web']['build']['dockerfile']).is_file())

    def test_better_auth_uses_cli_schema_then_drizzle_migration(self):
        readme = (ROOT / '.neander/blocks/better-auth/README.md').read_text()
        self.assertIn('pnpm exec auth generate', readme)
        self.assertIn('--config .neander/auth-schema-config.ts', readme)
        self.assertIn('--output server/auth-schema.ts', readme)
        self.assertIn('pnpm exec drizzle-kit generate', readme)
        self.assertIn('Do not use `auth migrate`', readme)
        self.assertIn('node --env-file=.env.local .neander/migrate.mjs', readme)
        checker = (ROOT / '.neander/blocks/better-auth/.neander/check-auth.mjs.example').read_text()
        self.assertIn('runtime verification only', checker)


if __name__ == '__main__':
    unittest.main()
