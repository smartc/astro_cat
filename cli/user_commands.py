"""User account commands."""

import sys

import click

import auth
from cli.utils import get_db_service, load_app_config
from models import User


def register_commands(cli):
    """Register user commands with main CLI."""

    @cli.group('user')
    def user_group():
        """Manage the login for the web interface."""

    @user_group.command('set-password')
    @click.argument('username', required=False)
    @click.pass_context
    def set_password(ctx, username):
        """Set a new password, for example if you forgot it.

        Creates the user if there isn't one yet. Logs the user out everywhere.

        Examples:
            python -m main user set-password
        """
        config, _, _, _ = load_app_config(ctx.obj['config_path'])
        session = get_db_service(config).db_manager.get_session()
        try:
            users = session.query(User).all()
            if username is None:
                username = users[0].username if len(users) == 1 else click.prompt('Username')
            user = auth.find_user(session, username)
            if users and not user:
                raise auth.AuthError(f"There is no user called {username}")

            password = click.prompt(f"New password for {user.username if user else username}",
                                    hide_input=True, confirmation_prompt=True)
            if user:
                auth.set_password(session, user, password)
                click.echo(f"✓ Password changed for {user.username}")
            else:
                user = auth.create_user(session, username, password)
                click.echo(f"✓ Created user {user.username}")
        except auth.AuthError as e:
            click.echo(f"✗ {e}")
            sys.exit(1)
        finally:
            session.close()
