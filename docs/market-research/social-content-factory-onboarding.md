# Social Content Factory Onboarding Audit

Дата: 2026-05-28

Scope: public signup, landing, and onboarding-gate screens captured with Puppeteer. Accounts were not created where services required email/OTP/CAPTCHA/manual identity checks.

Registration status: accounts were not created in this run because no inbox/OTP access was available. A complete post-registration onboarding pass requires a dedicated email address, OTP forwarding, and manual handling for any CAPTCHA/payment/SSO gates.

## Summary

| Service | Captures | Fields/questions found | Auth hints | Blockers |
|---|---:|---:|---|---|
| Canva | 3 | 0 | Continue with Google<br>Continue with Facebook<br>Continue with email<br>Continue another way | - |
| Predis.ai | 4 | 9 | Google<br>Facebook<br>Apple | payment_or_trial_prompt |
| Pippit | 4 | 2 | Create Facebook Cover Photos | payment_or_trial_prompt |
| Buffer | 4 | 7 | Buffer × Facebook Buffer × Facebook<br>Buffer × Google Business Profile Buffer × Google Business Profile<br>Facebook<br>Google Business Profile | payment_or_trial_prompt |
| Metricool | 3 | 5 | Schedule Facebook posts<br>Google<br>Facebook | payment_or_trial_prompt |
| Creatify | 4 | 0 | Facebook ads<br>Launch Ads Push to Meta, TikTok, AppLovin, Google<br>Accessories<br>Apparel & Accessories | - |
| HeyGen | 3 | 3 | Sign in with Apple<br>Use email<br>Use SSO<br>Sign in with SSO | - |
| InVideo | 3 | 3 | Continue<br>Continue with Google<br>Continue with Apple | - |

## Details

### Canva

#### Signup to Canva

- URL: https://www.canva.com/en_gb/signup/
- Screenshot: [canva/01-url-1.png](social-content-factory-onboarding/canva/01-url-1.png)
- Headings: Log in or sign up in seconds
- Auth options/hints: Continue with Google | Continue with Facebook | Continue with email | Continue another way
- Fields/questions visible: none on this screen

#### Signup to Canva

- URL: https://www.canva.com/en_gb/signup/
- Screenshot: [canva/02-after-cta-1.png](social-content-factory-onboarding/canva/02-after-cta-1.png)
- Headings: Log in or sign up in seconds
- Auth options/hints: Continue with Google | Continue with Facebook | Continue with email | Continue another way
- Fields/questions visible: none on this screen

#### Just a moment...

- URL: https://www.canva.com/features/ai-video-generator/
- Screenshot: [canva/03-url-2.png](social-content-factory-onboarding/canva/03-url-2.png)
- Headings: We’ll have you designing again soon
- Fields/questions visible: none on this screen

### Predis.ai

#### AI Auto Post to Social Media - Schedule & Publish Posts Automatically

- URL: https://predis.ai/auto-post/
- Screenshot: [predis/01-url-1.png](social-content-factory-onboarding/predis/01-url-1.png)
- Headings: Generate a month of social media content. Posted automatically. | Set it up in 2 minutes. It runs forever. | Connect your brand | AI generates your content | It posts automatically | This is what it makes. | She stopped managing social media. It still posts every day. | Seamless Integration With Social Media Platforms
- Fields/questions visible: none on this screen

#### AI Ad Generator - Predis.ai | Sign Up

- URL: https://app.predis.ai/signup/
- Screenshot: [predis/02-after-cta-1.png](social-content-factory-onboarding/predis/02-after-cta-1.png)
- Headings: Create your Free account
- Auth options/hints: Google | Facebook | Apple
- Blockers detected: payment_or_trial_prompt

Fields/questions visible:

- Enter your name (input:text)
- Email Address (input:email)
- Password (input:password)

#### AI Ad Generator - Predis.ai | Sign Up

- URL: https://app.predis.ai/signup
- Screenshot: [predis/03-url-2.png](social-content-factory-onboarding/predis/03-url-2.png)
- Headings: Create your Free account
- Auth options/hints: Google | Facebook | Apple
- Blockers detected: payment_or_trial_prompt

Fields/questions visible:

- Enter your name (input:text)
- Email Address (input:email)
- Password (input:password)

#### AI Ad Generator - Predis.ai | Sign Up

- URL: https://app.predis.ai/signup
- Screenshot: [predis/04-after-cta-2.png](social-content-factory-onboarding/predis/04-after-cta-2.png)
- Headings: Create your Free account
- Auth options/hints: Google | Facebook | Apple
- Blockers detected: payment_or_trial_prompt

Fields/questions visible:

- Enter your name (input:text)
- Email Address (input:email)
- Password (input:password)

### Pippit

#### Pippit AI: Free AI Video Generator | Your Smart Creative Agent

- URL: https://www.pippit.ai/
- Screenshot: [pippit/01-url-1.png](social-content-factory-onboarding/pippit/01-url-1.png)
- Headings: Pippit AI | No idea? Try the following ideas: | TikTok ecosystem brands | Video Agent | Anything to Video | Reference Video | Video Translation | Sale Handbag Cleanser Add Image

Fields/questions visible:

- (unlabeled field) (textarea)

#### Pippit AI: Free AI Video Generator | Your Smart Creative Agent

- URL: https://www.pippit.ai/
- Screenshot: [pippit/02-after-cta-1.png](social-content-factory-onboarding/pippit/02-after-cta-1.png)
- Headings: Pippit AI | No idea? Try the following ideas: | TikTok ecosystem brands | Video Agent | Anything to Video | Reference Video | Video Translation | Sale Handbag Cleanser Add Image

Fields/questions visible:

- (unlabeled field) (textarea)

#### Pippit AI Agent Platform for E-commerce: Boost Sales with Content Automation

- URL: https://www.pippit.ai/create/e-commerce-platform
- Screenshot: [pippit/03-url-2.png](social-content-factory-onboarding/pippit/03-url-2.png)
- Headings: AI Agent Platform for E-commerce | Key features of Pippit's AI agent for e-commerce | One-click video solution to cut e-commerce costs | Build your product reputation with AI avatars | Convert your off-site traffic into on-site sales | Benefits of Pippit's AI agent for e-commerce | E-commerce integration | BFCM campaign response
- Auth options/hints: Create Facebook Cover Photos
- Blockers detected: payment_or_trial_prompt
- Fields/questions visible: none on this screen

#### Pippit AI Agent Platform for E-commerce: Boost Sales with Content Automation

- URL: https://www.pippit.ai/create/e-commerce-platform
- Screenshot: [pippit/04-after-cta-2.png](social-content-factory-onboarding/pippit/04-after-cta-2.png)
- Headings: AI Agent Platform for E-commerce | Key features of Pippit's AI agent for e-commerce | One-click video solution to cut e-commerce costs | Build your product reputation with AI avatars | Convert your off-site traffic into on-site sales | Benefits of Pippit's AI agent for e-commerce | E-commerce integration | BFCM campaign response
- Auth options/hints: Create Facebook Cover Photos
- Blockers detected: payment_or_trial_prompt
- Fields/questions visible: none on this screen

### Buffer

#### Buffer: Social media management for everyone

- URL: https://buffer.com/
- Screenshot: [buffer/01-url-1.png](social-content-factory-onboarding/buffer/01-url-1.png)
- Headings: Buffer API IS HERE | Buffer | Your social media workspace | Buffer is trusted by over 100,000 businesses and individuals | Core features | PUBLISH | CREATE | COMMUNITY
- Auth options/hints: Buffer × Facebook Buffer × Facebook | Buffer × Google Business Profile Buffer × Google Business Profile | Facebook | Google Business Profile
- Blockers detected: payment_or_trial_prompt

Fields/questions visible:

- Enter your email / Enter your email... / email (input:email)

#### Buffer - Sign Up

- URL: https://login.buffer.com/signup?product=buffer&plan=free&cycle=year&cta=bufferSite-globalNav-signup-1
- Screenshot: [buffer/02-after-cta-1.png](social-content-factory-onboarding/buffer/02-after-cta-1.png)
- Headings: Create account | Reply to comments across your favorite platforms

Fields/questions visible:

- Email / email (input:email)
- Create Password / password (input:password)

#### Buffer - Sign Up

- URL: https://login.buffer.com/signup
- Screenshot: [buffer/03-url-2.png](social-content-factory-onboarding/buffer/03-url-2.png)
- Headings: Create account | Reply to comments across your favorite platforms

Fields/questions visible:

- Email / email (input:email)
- Create Password / password (input:password)

#### Buffer - Sign Up

- URL: https://login.buffer.com/signup
- Screenshot: [buffer/04-after-cta-2.png](social-content-factory-onboarding/buffer/04-after-cta-2.png)
- Headings: Create account | Reply to comments across your favorite platforms

Fields/questions visible:

- Email / email (input:email)
- Create Password / password (input:password)

### Metricool

#### METRICOOL ▷ Social Media Management Tool

- URL: https://metricool.com/
- Screenshot: [metricool/01-url-1.png](social-content-factory-onboarding/metricool/01-url-1.png)
- Headings: Plan, measure, and manage it all in one tool that saves time and gives you full control over your social media. | Every week, thousands of Social Media Managers get 12 hours of their life back | By trading the chaos of endless tabs and windows for a clean, organized workspace | Plan smarter | Automate the boring stuff | Analyze with clear data | A management tool as human as you are | Planner, assistant, and calendar
- Auth options/hints: Schedule Facebook posts
- Blockers detected: payment_or_trial_prompt

Fields/questions visible:

- lang_choice_1 (select)

#### https://app.metricool.com/register?_gl=1*1q4kgu1*_ga*MTM1NzIyMTEyNi4xNzc5OTczNzU5*_ga_XNWPVKYTBS*czE3Nzk5NzM3NTgkbzEkZzAkdDE3Nzk5NzM3NTkkajYwJGwwJGgxMzQyOTM2Nzgx*_gcl_au*Mzg1MjAxMzE4LjE3Nzk5NzM3NjA.

- URL: https://app.metricool.com/register?_gl=1*1q4kgu1*_ga*MTM1NzIyMTEyNi4xNzc5OTczNzU5*_ga_XNWPVKYTBS*czE3Nzk5NzM3NTgkbzEkZzAkdDE3Nzk5NzM3NTkkajYwJGwwJGgxMzQyOTM2Nzgx*_gcl_au*Mzg1MjAxMzE4LjE3Nzk5NzM3NjA.
- Screenshot: [metricool/02-after-cta-1.png](social-content-factory-onboarding/metricool/02-after-cta-1.png)
- Auth options/hints: Google | Facebook

Fields/questions visible:

- Enter your email / email (input:text)
- Write your password here / password (input:password)
- I have read and accept Metricool's Legal Terms. / termsAndConditions (input:checkbox)
- I do not wish to receive communications about news, offers and/or promotions from Metricool (input:checkbox)

#### Error

- URL: https://app.metricool.com/signup
- Screenshot: [metricool/03-url-2.png](social-content-factory-onboarding/metricool/03-url-2.png)
- Fields/questions visible: none on this screen

### Creatify

#### AI Video Generator Tool Using Product URL

- URL: https://creatify.design/features/url-to-video
- Screenshot: [creatify/01-url-1.png](social-content-factory-onboarding/creatify/01-url-1.png)
- Headings: URL to AI generated video ad | Turn product URL into AI video ads | Generate AI video ad creatives from product URLs | Supported e-commerce platforms | Create AI video ads in bulk | Engage your audience with realistic AI avatars | Make AI avatar videos in a few clicks | How video avatar can help you achieve better ROI
- Auth options/hints: Facebook ads
- Fields/questions visible: none on this screen

#### AI Video Generator Tool Using Product URL

- URL: https://creatify.design/features/url-to-video
- Screenshot: [creatify/02-after-cta-1.png](social-content-factory-onboarding/creatify/02-after-cta-1.png)
- Headings: URL to AI generated video ad | Turn product URL into AI video ads | Generate AI video ad creatives from product URLs | Supported e-commerce platforms | Create AI video ads in bulk | Engage your audience with realistic AI avatars | Make AI avatar videos in a few clicks | How video avatar can help you achieve better ROI
- Auth options/hints: Facebook ads
- Fields/questions visible: none on this screen

#### Creatify - Generate winning ads with the help of AI

- URL: https://app.creatify.ai/home
- Screenshot: [creatify/03-url-2.png](social-content-factory-onboarding/creatify/03-url-2.png)
- Headings: WHAT ARE YOU MAKING TODAY? | MORE WAYS TO CREATE | ANALYZE & LAUNCH | START FROM A PROVEN FORMAT
- Auth options/hints: Launch Ads Push to Meta, TikTok, AppLovin, Google | Accessories | Apparel & Accessories
- Fields/questions visible: none on this screen

#### Creatify - Generate winning ads with the help of AI

- URL: https://app.creatify.ai/tool/ai-avatar
- Screenshot: [creatify/04-after-cta-2.png](social-content-factory-onboarding/creatify/04-after-cta-2.png)
- Headings: WHAT ARE YOU MAKING TODAY? | MORE WAYS TO CREATE | ANALYZE & LAUNCH | START FROM A PROVEN FORMAT
- Auth options/hints: Launch Ads Push to Meta, TikTok, AppLovin, Google | Accessories | Apparel & Accessories
- Fields/questions visible: none on this screen

### HeyGen

#### Create High-Performing AI Video Ads in Minutes | HeyGen

- URL: https://www.heygen.com/use-cases/ai-video-ads
- Screenshot: [heygen/01-url-1.png](social-content-factory-onboarding/heygen/01-url-1.png)
- Headings: High-performing ad creation in minutes with AI video | Achieve more with AI video ads you can rely on | Produce stunning ads in minutes with zero hassle | Maximize ROI with dynamic, personalized ads | Effortless ad testing and optimization for maximum impact | Discover how top brands scale ad creation | Trivago | Tomorrow.io
- Fields/questions visible: none on this screen

#### Create High-Performing AI Video Ads in Minutes | HeyGen

- URL: https://www.heygen.com/use-cases/ai-video-ads
- Screenshot: [heygen/02-after-cta-1.png](social-content-factory-onboarding/heygen/02-after-cta-1.png)
- Headings: High-performing ad creation in minutes with AI video | Achieve more with AI video ads you can rely on | Produce stunning ads in minutes with zero hassle | Maximize ROI with dynamic, personalized ads | Effortless ad testing and optimization for maximum impact | Discover how top brands scale ad creation | Trivago | Tomorrow.io
- Fields/questions visible: none on this screen

#### HeyGen - Login

- URL: https://auth.heygen.com/
- Screenshot: [heygen/03-url-2.png](social-content-factory-onboarding/heygen/03-url-2.png)
- Headings: Two-Factor Authentication
- Auth options/hints: Sign in with Apple | Use email | Use SSO | Sign in with SSO

Fields/questions visible:

- Enter your email (input:email)
- Enter your work email (input:email)
- Enter 6-digit code (input:text)

### InVideo

Errors:

- https://invideo.io/: Protocol error (Page.captureScreenshot): Unable to capture screenshot

#### Invideo: AI video platform for serious creatives

- URL: https://invideo.io/
- Screenshot: [invideo/01-url-1.png](social-content-factory-onboarding/invideo/01-url-1.png)
- Headings: CREATE VIDEOS WITHOUT LIMITS | TRENDING | MOVIES | By Bharat | By Hyeongjun Kim | By Darryll Rapacon | By Prateek Sank Sinha | By Andrew Salter

Fields/questions visible:

- (unlabeled field) (textarea)

#### Turn ideas into videos | AI video creator | invideo AI

- URL: https://ai.invideo.io/signup
- Screenshot: [invideo/02-url-2.png](social-content-factory-onboarding/invideo/02-url-2.png)
- Auth options/hints: Continue | Continue with Google | Continue with Apple

Fields/questions visible:

- Email address / email_id (input:text)

#### Turn ideas into videos | AI video creator | invideo AI

- URL: https://ai.invideo.io/signup
- Screenshot: [invideo/03-after-cta-2.png](social-content-factory-onboarding/invideo/03-after-cta-2.png)
- Auth options/hints: Continue | Continue with Google | Continue with Apple

Fields/questions visible:

- Email address / email_id (input:text)
