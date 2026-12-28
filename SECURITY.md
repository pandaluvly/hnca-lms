# Security

Report a vulnerability through GitHub private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. Please do not open a public issue or pull request for it.

Include the route or file, the steps to reproduce, and what an attacker gains. Test on your own installation, never on a site that holds other people's data.

We aim to send a first reply within 3 days. A fix can take longer, and we will tell you where it stands.

Only the latest commit on `main` gets security fixes. There is no bug bounty.

The parts we most want to hear about: sign-in and sessions, one class reading another class's data, webhooks that accept unsigned requests, upload links, and admin routes.

If you run your own copy, you are responsible for its secrets and its student data. Rotate any secret that has been committed or pasted somewhere, even if you deleted it later.
